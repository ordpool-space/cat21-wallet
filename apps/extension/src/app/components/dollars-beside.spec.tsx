// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { WalletSettings, letTooltipsOpen, settingsWith } from '@tests/unit/hidden-amounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMoney } from '@leather.io/utils';

import { PlainSendAvailableBalance } from '@app/features/plain-send-coins/plain-send-coins-notice';
import type { PlainSendCoinsView } from '@app/features/plain-send-coins/use-plain-send-coins';
import { ChangedFee } from '@app/features/shown-fee/changed-fee';

import { DroppedChangeLine } from './dropped-change-line';

/* The amounts beside which nothing else on the page has their value in dollars. The two of
   "Increase fee" are in `increase-fee-hidden-balance.spec.tsx`. */

const known = vi.hoisted(() => ({ dollars: 50_000, mode: 'mainnet' }));

vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useCryptoCurrencyMarketDataMeanAverage: () =>
    known.dollars ? { price: createMoney(known.dollars * 100, 'USD') } : null,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ name: 'The network', chain: { bitcoin: { mode: known.mode } } }),
}));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({ chain: { bitcoin: { bitcoinNetwork: known.mode } } }),
}));

const coins: PlainSendCoinsView = {
  status: 'ready',
  contentCheck: 'checked',
  spendable: [
    {
      address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
      txid: 'aa'.repeat(32),
      vout: 0,
      value: 5_100_000,
      path: "m/84'/0'/0'/0/0",
      keyOrigin: "00000000/84'/0'/0'/0/0",
    },
  ],
  keptOut: { assets: [], unknown: [], scanning: [] },
  unchecked: [],
  retryScans: vi.fn(),
  isReadAgain: false,
  refetchCoins: () => Promise.resolve(),
  held: null,
  heldCoins: [],
  coinsUnknown: null,
  readAgain: () => Promise.resolve(),
};

function textOnPage() {
  return document.body.textContent?.replace(/\s+/gu, ' ');
}
function openAvailable({ isPrivate }: { isPrivate: boolean }) {
  render(
    <WalletSettings store={settingsWith({ isHidden: isPrivate })}>
      <PlainSendAvailableBalance coins={coins} isPrivate={isPrivate} />
    </WalletSettings>
  );
}
function openChangedFee() {
  render(<ChangedFee fee={createMoney(1_686, 'BTC')} rate={12.004} />);
  return screen
    .getByTestId(SendCryptoAssetSelectors.ChangedFeeAmount)
    .textContent?.replace(/\s/gu, ' ');
}

beforeEach(() => {
  letTooltipsOpen();
  known.dollars = 50_000;
  known.mode = 'mainnet';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('an amount in bitcoin has its value in dollars beside it', () => {
  it('in "Available balance" of a send', () => {
    openAvailable({ isPrivate: false });
    expect(textOnPage()).toContain('Available balance0.05100000 BTC ($2,550.00)');
  });

  it('in "Available balance" of a send, and both are hidden together', () => {
    openAvailable({ isPrivate: true });
    expect(textOnPage()).toContain('Available balance***');
    expect(textOnPage()).not.toMatch(/\$|BTC|051|2,550/u);
  });

  it('in the fee a request has to be approved for again', () => {
    expect(openChangedFee()).toBe('1 686 sats ($0.84)');
  });

  it.each([
    [0, ''],
    [1, 'This includes 1 sat (<$0.01) of change that is too small to send back to you.'],
    [293, 'This includes 293 sats ($0.15) of change that is too small to send back to you.'],
  ])('in the sentence about change too small to send back: %i', (sats, line) => {
    render(<DroppedChangeLine sats={sats} />);
    expect(textOnPage()).toBe(line);
  });
});

describe('an amount in bitcoin stands alone', () => {
  it.each([
    ['without a price', 0, 'mainnet'],
    ['on testnet', 50_000, 'testnet'],
    ['on signet', 50_000, 'signet'],
  ])('%s', (_, dollars, mode) => {
    known.dollars = dollars;
    known.mode = mode;
    expect(openChangedFee()).toBe('1 686 sats');
    render(<DroppedChangeLine sats={293} />);
    openAvailable({ isPrivate: false });
    expect(textOnPage()).toContain(
      'This includes 293 sats of change that is too small to send back to you.'
    );
    expect(textOnPage()).toContain('Available balance0.05100000 BTC');
    expect(textOnPage()).not.toContain('$');
  });
});
