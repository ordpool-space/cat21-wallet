// @vitest-environment jsdom
import { hexToBytes } from '@stacks/common';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCheckTaprootUtxos } from './use-check-taproot-utxos';

/* HACK -- Cat21: the taproot warning fails closed. When the wallet could not
   read its coins it cannot tell whether a transaction spends taproot coins,
   so the warning shows, in its own wording, before anything is broadcast. The
   coin hook and the warning dialog are mocked as the hook's collaborators. */

const coins = vi.hoisted(() => {
  const stub: {
    current: { coinState: { state: string }; utxos: Record<string, object[]> };
  } = { current: { coinState: { state: 'known' }, utxos: {} } };
  return stub;
});
const dialog = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock('../utxos/utxos.hooks', () => ({ useCurrentUtxos: () => coins.current }));
vi.mock(
  '../../../features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog',
  () => ({
    TaprootUtxoWarningDialog: dialog,
  })
);

const TXID = 'ab'.repeat(32);
const inputs = [{ txid: hexToBytes(TXID), index: 1 }];

function knownCoins(address: string) {
  const utxo = { txid: TXID, vout: 1, address };
  return {
    coinState: { state: 'known' },
    utxos: { confirmed: [utxo], inbound: [], available: [] },
  };
}

beforeEach(() => {
  dialog.call.mockReset();
});

async function check() {
  const { result } = renderHook(() => useCheckTaprootUtxos());
  let halt = false;
  await act(async () => {
    halt = await result.current.checkIfInputsIncludeTaproot(inputs);
  });
  return halt;
}

describe('useCheckTaprootUtxos', () => {
  it('warns when the coins could not be read, and halts unless the user accepts', async () => {
    coins.current = {
      coinState: { state: 'unknown' },
      utxos: { confirmed: [], inbound: [], available: [] },
    };
    dialog.call.mockResolvedValue({ userAcceptedRisk: false });
    expect(await check()).toBe(true);
    expect(dialog.call).toHaveBeenCalledWith({ reason: 'coins-unknown' });
  });

  it('warns while the coins are still loading', async () => {
    coins.current = {
      coinState: { state: 'loading' },
      utxos: { confirmed: [], inbound: [], available: [] },
    };
    dialog.call.mockResolvedValue({ userAcceptedRisk: true });
    expect(await check()).toBe(false);
    expect(dialog.call).toHaveBeenCalledWith({ reason: 'coins-unknown' });
  });

  it('warns about a taproot coin it knows', async () => {
    coins.current = knownCoins('bcrt1pxyz');
    dialog.call.mockResolvedValue({ userAcceptedRisk: false });
    expect(await check()).toBe(true);
    expect(dialog.call).toHaveBeenCalledWith({ reason: 'taproot' });
  });

  it('stays quiet for a known native segwit coin', async () => {
    coins.current = knownCoins('bcrt1qxyz');
    expect(await check()).toBe(false);
    expect(dialog.call).not.toHaveBeenCalled();
  });
});
