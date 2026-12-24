import { UNLOCKED_KEY } from '@shared/storage/unlocked-key';

interface AgentCheckSignalsArgs {
  /** `chrome.storage.onChanged`: a lock removes the unlocked mark from the session area. */
  onChanged: {
    addListener(
      listener: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
    ): void;
  };
  /** The stored wallet state; `accountId` is empty until it was read. */
  walletState: {
    read(): { accountId: string; networkConfiguration: { id: string } };
    subscribe(listener: () => void): unknown;
  };
  /** Of the coin checks of this worker (`classify-coin.ts`). */
  forgetCoinOrder(): void;
  /** Of the agent's signed bids (`createKeptBids`). */
  forgetKeptBids(): void;
}

/**
 * The signals the coin checks of agent calls run under. `forCall()` gives the
 * signal of a call that starts now; it is aborted when the wallet is locked or
 * another account becomes the active one, so no check of the call starts
 * afterwards. A later call gets a new signal. With both, and with another network,
 * the coins of the next call are checked in their own order again, and no signed bid of
 * before is posted.
 */
export function createAgentCheckSignals({
  onChanged,
  walletState,
  forgetCoinOrder,
  forgetKeptBids,
}: AgentCheckSignalsArgs) {
  let current = new AbortController();
  let accountId = walletState.read().accountId;
  let networkId = walletState.read().networkConfiguration.id;

  function forget() {
    forgetCoinOrder();
    forgetKeptBids();
  }
  function abortCalls() {
    current.abort();
    forget();
    current = new AbortController();
  }

  onChanged.addListener((changes, areaName) => {
    if (areaName !== 'session' || !(UNLOCKED_KEY in changes)) return;
    if (changes[UNLOCKED_KEY].newValue === undefined) abortCalls();
  });
  walletState.subscribe(() => {
    const { accountId: next, networkConfiguration } = walletState.read();
    if (networkConfiguration.id !== networkId) forget();
    networkId = networkConfiguration.id;
    if (next === accountId) return;
    // The first read of the stored state is no change of account.
    if (accountId !== '') abortCalls();
    accountId = next;
  });

  return {
    forCall(): AbortSignal {
      return current.signal;
    },
  };
}
