// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TaprootUtxoWarningDialog } from './taproot-utxo-warning-dialog';

/* HACK -- Cat21: the warning names why it shows: taproot coins among the
   inputs, or coins the wallet could not read. */

vi.mock('@shared/utils/analytics', () => ({ analytics: { track: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function open(reason: 'taproot' | 'coins-unknown') {
  render(<TaprootUtxoWarningDialog.Root />);
  const answer = vi.fn();
  act(() => {
    void TaprootUtxoWarningDialog.call({ reason }).then(answer);
  });
  return answer;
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

  it('goes on after one second only, and cancels at once', async () => {
    vi.useFakeTimers();
    const answer = open('taproot');
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /I understand/u });
    expect(button.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(false);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(button.disabled).toBe(false);
    expect(answer).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(button, { detail: 1 });
      await Promise.resolve();
    });
    expect(answer).toHaveBeenCalledWith({ userAcceptedRisk: true });
  });
});
