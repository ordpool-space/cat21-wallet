// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';

import { cleanup, render } from '@testing-library/react';
import {
  WalletSettings,
  amountsOnPage,
  letTooltipsOpen,
  settingsWith,
} from '@tests/unit/hidden-amounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type BitcoinTx, createMarketData, createMarketPair } from '@leather.io/models';
import { createBtcBalance, createMoney } from '@leather.io/utils';

import { AccountTotalBalance } from '@app/components/account-total-balance';
import { BtcBalance } from '@app/components/balance/btc-balance';
import { BitcoinTransactionItem } from '@app/components/bitcoin-transaction-item/bitcoin-transaction-item';
import { BtcCryptoAssetItem } from '@app/features/asset-list/bitcoin/btc-crypto-asset-item/btc-crypto-asset-item';
import { AccountCard } from '@app/pages/home/components/account-card';
import { TokensTabHeader } from '@app/pages/home/components/tokens-tab-header';
import { ActiveAccountSendBalance } from '@app/pages/send/send-crypto-asset-form/components/recipient-accounts-dialog/active-account-send-balance';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

/* The places with a balance, each with the real setting, searched as a whole and with its
   tooltips open. The same search finds the amounts while they are shown. The balances and the
   coins are given in the shape their hooks return. */

const own = 'bc1qown';
const dollars = createMoney(255_100, 'USD');
const bitcoin = createBtcBalance(createMoney(5_100_000, 'BTC'));
// The value of 5 100 000 sats at it is $2,551.02.
const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(5_002_000, 'USD'));
const priced = { btc: createMoney(5_100_000, 'BTC'), quote: dollars };
// Above a million bitcoin, where upstream writes a short amount.
const muchBitcoin = createBtcBalance(createMoney(123_456_780_000_000, 'BTC'));
const coins = {
  status: 'ready' as const,
  contentCheck: 'checked' as const,
  spendable: [
    { txid: 'cd'.repeat(32), vout: 0, value: 5_100_000, address: own, path: '', keyOrigin: '' },
  ],
  keptOut: { assets: [], unknown: [], scanning: [] },
  unchecked: [],
};

vi.mock('@leather.io/services', () => ({}));
vi.mock('@app/pages/home/use-home-page-state', () => ({
  useHomePageState: () => ({
    totalBalance: { state: 'success', value: priced },
    availableBalance: { state: 'success', value: { state: 'known', value: priced } },
    balanceRetry: { isRetrying: false, retry: vi.fn() },
    isPrivateMode: useIsPrivateMode(),
    togglePrivateMode: vi.fn(),
  }),
}));
vi.mock('@app/pages/settings/components/network-switcher', () => ({
  NetworkSwitcherBadge: () => null,
}));
vi.mock('@app/common/hooks/use-scale-text', () => ({ useScaleText: () => undefined }));
vi.mock('@app/common/hooks/use-media-query', () => ({ useViewportMinWidth: () => false }));
vi.mock('@app/common/spam-filter/use-spam-filter', () => ({
  useSpamFilterWithWhitelist: () => (text: string) => text,
}));
vi.mock('@app/query/common/account-balance/account-balance.query', () => ({
  useAccountTotalBalance: () => ({ state: 'success', value: priced }),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => ({ fingerprint: 'f', accountIndex: 0 }),
}));
vi.mock('@app/query/bitcoin/balance/btc-balance.hooks', () => ({
  useCurrentBtcBalance: () => ({ state: 'known', btc: bitcoin, unchecked: [] }),
}));
vi.mock('@app/query/bitcoin/utxos/utxos.hooks', () => ({
  useCurrentUtxos: () => ({ coinState: { state: 'known' } }),
  useCurrentNativeSegwitUtxos: () => ({ coinState: { state: 'known' } }),
}));
vi.mock('@app/query/common/market-data/market-data.hooks', () => ({
  useBtcPrice: () => ({ isLoading: false, price }),
}));
vi.mock('@app/features/plain-send-coins/use-plain-send-coins', () => ({
  usePlainSendCoins: () => coins,
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks', () => ({
  useCurrentAccountNativeSegwitIndexZeroPayer: () => ({ address: own }),
}));
vi.mock('@app/store/accounts/blockchain/bitcoin/taproot-account.hooks', () => ({
  useCurrentAccountTaprootIndexZeroPayer: () => ({ address: 'bc1pown' }),
}));
vi.mock('@app/common/hooks/use-bitcoin-explorer-link', () => ({
  useBitcoinExplorerLink: () => ({ handleOpenBitcoinTxLink: vi.fn() }),
}));

/** A transaction that pays the account, or one it paid itself, waiting for a block. */
function transaction(direction: 'in' | 'out'): BitcoinTx {
  const [from, to] = direction === 'in' ? ['bc1qother', own] : [own, 'bc1qother'];
  const input = { scriptpubkey: '', scriptpubkey_asm: '', scriptpubkey_type: 'v0_p2wpkh' };
  return {
    txid: 'ab'.repeat(32),
    version: 2,
    locktime: 0,
    vin: [
      {
        txid: 'cd'.repeat(32),
        vout: 0,
        prevout: { ...input, scriptpubkey_address: from, value: 5_100_000 },
        scriptsig: '',
        scriptsig_asm: '',
        witness: [],
        is_coinbase: false,
        sequence: 0,
      },
    ],
    vout: [{ ...input, scriptpubkey_address: to, value: 5_100_000 }],
    size: 200,
    weight: 561,
    fee: 0,
    status: { confirmed: direction === 'in', block_height: 0, block_hash: '', block_time: 0 },
  };
}

const inBitcoin = ['0.051', '5100000'];
const inBoth = [...inBitcoin, '2551'];
const shownInBoth = ['0.051', '2551'];
const places: [string, () => ReactNode, string[], string[]][] = [
  ['the total balance on Home', () => <AccountCard />, inBoth, shownInBoth],
  ['the available balance on Home', () => <TokensTabHeader />, inBoth, shownInBoth],
  [
    'the row of bitcoin',
    () => (
      <BtcCryptoAssetItem
        balance={{
          btc: bitcoin,
          quote: { totalBalance: dollars, availableBalance: dollars },
          unchecked: [],
        }}
        isLoading={false}
      />
    ),
    inBoth,
    shownInBoth,
  ],
  [
    'the row of much bitcoin',
    () => (
      <BtcCryptoAssetItem
        balance={{ btc: muchBitcoin, quote: null, unchecked: [] }}
        isLoading={false}
      />
    ),
    ['1.23M', '1234567.8', '123456780000000'],
    ['1234567.8'],
  ],
  [
    'an account in a list',
    () => <AccountTotalBalance accountId={{ fingerprint: 'f', accountIndex: 0 }} />,
    inBoth,
    shownInBoth,
  ],
  [
    'the paying account in the list of recipients',
    () => <ActiveAccountSendBalance />,
    [...inBitcoin, '2551.02'],
    ['0.051', '2551.02'],
  ],
  ['the balance of an account in bitcoin', () => <BtcBalance />, inBitcoin, ['0.051']],
  [
    'a payment in the history on Home',
    () => <BitcoinTransactionItem transaction={transaction('in')} />,
    inBitcoin,
    ['0.051'],
  ],
  [
    'a waiting payment on Home',
    () => <BitcoinTransactionItem transaction={transaction('out')} />,
    inBitcoin,
    ['0.051'],
  ],
];

function openPlace(place: ReactNode, { isHidden }: { isHidden: boolean }) {
  render(
    <WalletSettings store={settingsWith({ isHidden })}>
      <MemoryRouter>{place}</MemoryRouter>
    </WalletSettings>
  );
}

beforeEach(letTooltipsOpen);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a place with a balance', () => {
  it.each(places)('has no amount anywhere while amounts are hidden: %s', (_, place, amounts) => {
    openPlace(place(), { isHidden: true });
    expect(amountsOnPage(amounts)).toEqual([]);
    expect(document.body.textContent).toContain('***');
  });

  it.each(places)('has the amount while amounts are shown: %s', (_, place, amounts, shown) => {
    openPlace(place(), { isHidden: false });
    expect(amountsOnPage(amounts)).toEqual(shown);
  });
});
