// @vitest-environment jsdom
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CoreAssetSelectors } from '@tests/selectors/mocked-tokens.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBtcBalance, createMoney } from '@leather.io/utils';

import { BtcCryptoAssetItem } from './btc-crypto-asset-item';

const isPrivate = vi.hoisted(() => ({ current: false }));
vi.mock('@app/store/settings/settings.selectors', () => ({
  useIsPrivateMode: () => isPrivate.current,
}));
vi.mock('@app/common/spam-filter/use-spam-filter', () => ({
  useSpamFilterWithWhitelist: () => (text: string) => text,
}));

afterEach(() => {
  cleanup();
  isPrivate.current = false;
});

const btc = createBtcBalance(createMoney(120_000, 'BTC'));
const dollars = createMoney(6_000, 'USD');

function show(quote: { totalBalance: typeof dollars; availableBalance: typeof dollars } | null) {
  const onSelectAsset = vi.fn();
  render(
    <RadixTooltip.Provider>
      <BtcCryptoAssetItem
        balance={{ btc, unchecked: [], quote }}
        isLoading={false}
        onSelectAsset={onSelectAsset}
      />
    </RadixTooltip.Provider>
  );
  return { row: screen.getByTestId(CoreAssetSelectors.BtcAsset), onSelectAsset };
}

describe('the Bitcoin row', () => {
  it('has the amount and its value in dollars', () => {
    const { row } = show({ totalBalance: dollars, availableBalance: dollars });
    expect(row.textContent?.trim()).toBe('BitcoinBTC120\u00a0000\u00a0sats $60.00');
  });

  it('has the amount alone without a price, and can be chosen', () => {
    const { row, onSelectAsset } = show(null);
    expect(row.textContent?.trim()).toBe('BitcoinBTC120\u00a0000\u00a0sats');
    fireEvent.click(row);
    expect(onSelectAsset).toHaveBeenCalledTimes(1);
  });

  it('hides one amount without a price in private mode, not two', () => {
    isPrivate.current = true;
    expect(show({ totalBalance: dollars, availableBalance: dollars }).row.textContent?.trim()).toBe(
      'BitcoinBTC******'
    );
    cleanup();
    expect(show(null).row.textContent?.trim()).toBe('BitcoinBTC***');
  });
});

describe('the Bitcoin row: bitcoin first, dollars below', () => {
  it('keeps the line of the dollars, empty, without a price', () => {
    const dollarsId = `${CoreAssetSelectors.BtcAsset}-dollars`;
    show({ totalBalance: dollars, availableBalance: dollars });
    expect(screen.getByTestId(dollarsId).textContent).toBe('$60.00');
    cleanup();
    show(null);
    expect(screen.getByTestId(dollarsId).textContent).toBe('');
  });
});
