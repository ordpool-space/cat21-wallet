// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Formik } from 'formik';
import { afterEach, describe, expect, it } from 'vitest';

import { createMarketData, createMarketPair } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { SendFiatValue } from './send-fiat-value';

/* HACK -- Cat21: the send form shows no fiat value when no BTC price is known
   (FAMILY_UX money format), never $0.00. */

afterEach(cleanup);

function renderValue(
  marketData: Parameters<typeof SendFiatValue>[0]['marketData'],
  amount = '0.001'
) {
  return render(
    <Formik initialValues={{ amount }} onSubmit={() => undefined}>
      <SendFiatValue marketData={marketData} assetSymbol="BTC" />
    </Formik>
  );
}

describe('SendFiatValue', () => {
  it('shows no fiat value without a price', () => {
    const { container } = renderValue(null);
    expect(screen.queryByTestId(SendCryptoAssetSelectors.SendFiatValue)).toBeNull();
    expect(container.textContent).not.toContain('$');
  });

  it('shows the fiat value at a known price', async () => {
    // 59 273 USD per BTC, in cents: 0.001 BTC is 59.27 USD.
    renderValue(createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD')));
    expect((await screen.findByTestId(SendCryptoAssetSelectors.SendFiatValue)).textContent).toBe(
      '~ $59.27'
    );
  });

  const price = createMarketData(createMarketPair('BTC', 'USD'), createMoney(59273_00, 'USD'));

  it.each(['0,5', '21 000', '0x10', '1e-3', 'abc'])('%j is no amount and has no value', amount => {
    const { container } = renderValue(price, amount);
    expect(container.textContent).toBe('');
  });

  it.each([
    ['.5', '~ $29,636.50'],
    ['5.', '~ $296,365.00'],
  ])('%j has the value of what it says', async (amount, value) => {
    renderValue(price, amount);
    const line = await screen.findByTestId(SendCryptoAssetSelectors.SendFiatValue);
    expect(line.textContent).toBe(value);
  });
});
