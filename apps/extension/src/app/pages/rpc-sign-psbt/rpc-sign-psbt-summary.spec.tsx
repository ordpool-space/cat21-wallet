// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the page after a request whose transaction was sent
 * Faked:  the block explorer, the toasts, whether the page of the request was still open
 * Proves: every amount it is opened with stands beside its label; use-rpc-sign-psbt.spec.ts
 *         covers what it is opened with
 */
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { rowsOfInfoCard } from '@tests/unit/info-card-rows';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RpcSignPsbtSummary } from './rpc-sign-psbt-summary';

vi.mock('@app/common/hooks/use-bitcoin-explorer-link', () => ({
  useBitcoinExplorerLink: () => ({ handleOpenBitcoinTxLink: () => undefined }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({}) }));
vi.mock('@app/routes/hooks/use-send-outcome', () => ({
  useSendOutcome: () => ({ outcome: 'none' }),
}));

afterEach(cleanup);

function openWith(amounts: Record<string, string>) {
  const state = { ...amounts, txId: 'aa', txLink: { blockchain: 'bitcoin', txId: 'aa' } };
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
      <RpcSignPsbtSummary />
    </MemoryRouter>
  );
}
/** The large amount, with its value below it. */
function topOfPage() {
  const amount = screen.getByTestId(SharedComponentsSelectors.InfoCardAssetValue);
  return amount.parentElement?.textContent;
}
function open(txFiatValue: string) {
  openWith({
    txValue: '5 000 sats',
    txFiatValue,
    txFiatValueSymbol: 'USD',
    totalSpend: '5 500 sats ($3.26)',
    sendingValue: '5 000 sats ($2.96)',
    fee: '500 sats ($0.30)',
  });
  return topOfPage();
}

describe('the page after a sent request', () => {
  it('shows the amount sent, its value below it, the total, the amount and the fee', () => {
    expect(open('$2.96')).toBe('5 000 sats~ $2.96\u00a0USD');
    expect(rowsOfInfoCard()).toEqual([
      ['Total spend', '5 500 sats ($3.26)'],
      ['Sending', '5 000 sats ($2.96)'],
      ['Fee', '500 sats ($0.30)'],
    ]);
  });

  it('shows no line for the value without one', () => {
    expect(open('')).toBe('5 000 sats');
  });

  it('leaves out each row that has no amount', () => {
    const total = { txValue: '5 500 sats', totalSpend: '5 500 sats ($3.26)' };
    openWith({ ...total, txFiatValue: '$3.26', txFiatValueSymbol: 'USD' });
    expect(topOfPage()).toBe('5 500 sats~ $3.26\u00a0USD');
    expect(rowsOfInfoCard()).toEqual([['Total spend', '5 500 sats ($3.26)']]);
  });

  it('shows neither a total nor a fee when the fee is not known', () => {
    openWith({ txValue: '5 000 sats', sendingValue: '5 000 sats' });
    expect(rowsOfInfoCard()).toEqual([['Sending', '5 000 sats']]);
  });

  it('shows only its two buttons without any amount', () => {
    const { container } = openWith({});
    expect(container.textContent).toBe('View detailsCopy ID');
  });
});
