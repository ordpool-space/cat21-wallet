// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TaprootUtxoWarningDialog } from './taproot-utxo-warning-dialog';

/* HACK -- Cat21: the warning names why it shows: taproot coins among the
   inputs, or coins the wallet could not read. */

vi.mock('@shared/utils/analytics', () => ({ analytics: { track: vi.fn() } }));

afterEach(cleanup);

function open(reason: 'taproot' | 'coins-unknown') {
  render(<TaprootUtxoWarningDialog.Root />);
  act(() => {
    void TaprootUtxoWarningDialog.call({ reason });
  });
}

describe('TaprootUtxoWarningDialog', () => {
  it('says the coins could not be read when that is why it shows', () => {
    open('coins-unknown');
    expect(
      screen.getByTestId(SendCryptoAssetSelectors.TaprootUtxoWarningCoinsUnknown).textContent
    ).toContain('does not know your coins');
    expect(screen.queryByText(/You're spending taproot coins/u)).toBeNull();
  });

  it('says taproot coins are spent when that is why it shows', () => {
    open('taproot');
    expect(screen.getByText(/You're spending taproot coins/u)).toBeTruthy();
    expect(
      screen.queryByTestId(SendCryptoAssetSelectors.TaprootUtxoWarningCoinsUnknown)
    ).toBeNull();
  });
});
