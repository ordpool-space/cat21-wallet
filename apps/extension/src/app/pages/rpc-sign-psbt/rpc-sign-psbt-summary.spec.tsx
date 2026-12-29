// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the page after a request whose transaction was sent
 * Faked:  the block explorer, the toasts, whether the page of the request was still open
 * Proves: an amount that is not known has no row; use-rpc-sign-psbt.spec.ts covers what the
 *         page is opened with
 */
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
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

/** The rows of the page opened with these amounts, each as its label and its value. */
function rowsWith(amounts: { totalSpend: string | null; fee: string | null }) {
  const state = {
    ...amounts,
    sendingValue: '0.00005 BTC',
    txValue: '0.00005 BTC',
    txFiatValue: '',
    txFiatValueSymbol: '',
    txId: 'aa',
    txLink: { blockchain: 'bitcoin', txId: 'aa' },
  };
  render(
    <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
      <RpcSignPsbtSummary />
    </MemoryRouter>
  );
  return screen
    .getAllByTestId(SharedComponentsSelectors.InfoCardRowValue)
    .map(value => value.parentElement?.textContent);
}

describe('the page after a sent request', () => {
  it('shows the total, the amount and the fee', () => {
    expect(rowsWith({ totalSpend: '0.000055 BTC', fee: '0.00000500 BTC' })).toEqual([
      'Total spend0.000055 BTC',
      'Sending0.00005 BTC',
      'Fee0.00000500 BTC',
    ]);
  });

  it('shows neither a total nor a fee when the fee is not known', () => {
    expect(rowsWith({ totalSpend: null, fee: null })).toEqual(['Sending0.00005 BTC']);
  });
});
