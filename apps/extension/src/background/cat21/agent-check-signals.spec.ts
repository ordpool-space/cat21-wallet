import { describe, expect, it, vi } from 'vitest';

import { UNLOCKED_KEY } from '@shared/storage/unlocked-key';

import { createAgentCheckSignals } from './agent-check-signals';

type StorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;

function signalsOver(accountId: string) {
  const storageListeners: StorageListener[] = [];
  const stateListeners: (() => void)[] = [];
  const state = { accountId, networkConfiguration: { id: 'mainnet' } };
  const forgetCoinOrder = vi.fn();
  const forgetKeptBids = vi.fn();
  const signals = createAgentCheckSignals({
    onChanged: { addListener: listener => storageListeners.push(listener) },
    walletState: { read: () => state, subscribe: listener => stateListeners.push(listener) },
    forgetCoinOrder,
    forgetKeptBids,
  });
  return {
    signals,
    forgetCoinOrder,
    forgetKeptBids,
    storageChanges(changes: Record<string, { newValue?: unknown }>, area: string) {
      for (const listener of storageListeners) listener(changes, area);
    },
    walletStateIs(next: string, network = 'mainnet') {
      state.accountId = next;
      state.networkConfiguration = { id: network };
      for (const listener of stateListeners) listener();
    },
  };
}

describe('createAgentCheckSignals', () => {
  it('a lock aborts the calls that run, and a later call gets a fresh signal', () => {
    const { signals, storageChanges } = signalsOver('a:0');
    const running = signals.forCall();
    // `chrome.storage` names a removed entry without a `newValue`.
    storageChanges({ [UNLOCKED_KEY]: {} }, 'session');
    expect(running.aborted).toBe(true);
    expect(signals.forCall().aborted).toBe(false);
  });

  it('an unlock, another session entry and another area abort nothing', () => {
    const { signals, storageChanges } = signalsOver('a:0');
    const running = signals.forCall();
    storageChanges({ [UNLOCKED_KEY]: { newValue: true } }, 'session');
    storageChanges({ other: {} }, 'session');
    storageChanges({ [UNLOCKED_KEY]: {} }, 'local');
    expect(running.aborted).toBe(false);
  });

  it('a change of the active account aborts the calls that run', () => {
    const { signals, walletStateIs } = signalsOver('a:0');
    const running = signals.forCall();
    walletStateIs('a:1');
    expect(running.aborted).toBe(true);
    expect(signals.forCall().aborted).toBe(false);
  });

  it('a lock, another account and another network forget the order of the coins', () => {
    const { signals, forgetCoinOrder, storageChanges, walletStateIs } = signalsOver('a:0');
    walletStateIs('a:0');
    expect(forgetCoinOrder).not.toHaveBeenCalled();
    storageChanges({ [UNLOCKED_KEY]: {} }, 'session');
    expect(forgetCoinOrder).toHaveBeenCalledTimes(1);
    walletStateIs('a:1');
    expect(forgetCoinOrder).toHaveBeenCalledTimes(2);
    const running = signals.forCall();
    walletStateIs('a:1', 'regtest');
    expect(forgetCoinOrder).toHaveBeenCalledTimes(3);
    // The call goes on: its checks name the network they are for.
    expect(running.aborted).toBe(false);
  });

  it.each<[string, (wallet: ReturnType<typeof signalsOver>) => void]>([
    ['a lock', ({ storageChanges }) => storageChanges({ [UNLOCKED_KEY]: {} }, 'session')],
    ['another account', ({ walletStateIs }) => walletStateIs('a:1')],
    ['another network', ({ walletStateIs }) => walletStateIs('a:0', 'testnet4')],
    ['the removal of the wallet', ({ walletStateIs }) => walletStateIs('')],
  ])('%s forgets the signed bids', (_label, change) => {
    const wallet = signalsOver('a:0');
    wallet.walletStateIs('a:0');
    expect(wallet.forgetKeptBids).not.toHaveBeenCalled();
    change(wallet);
    expect(wallet.forgetKeptBids).toHaveBeenCalledTimes(1);
  });

  it('the first read of the stored state and a write of the same account abort nothing', () => {
    const { signals, walletStateIs } = signalsOver('');
    const running = signals.forCall();
    walletStateIs('a:0');
    walletStateIs('a:0');
    expect(running.aborted).toBe(false);
    walletStateIs('a:1');
    expect(running.aborted).toBe(true);
  });
});
