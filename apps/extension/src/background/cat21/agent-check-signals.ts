import { UNLOCKED_KEY } from '@shared/storage/unlocked-key';

interface AgentCheckSignalsArgs {
  /** `chrome.storage.onChanged`: a lock removes the unlocked mark from the session area. */
  onChanged: {
    addListener(
      listener: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void
    ): void;
  };
  /** The stored wallet state; `accountId` is empty until it was read. */
  walletState: { read(): { accountId: string }; subscribe(listener: () => void): unknown };
}

/**
 * The signals the coin checks of agent calls run under. `forCall()` gives the
 * signal of a call that starts now; it is aborted when the wallet is locked or
 * another account becomes the active one, so no check of the call starts
 * afterwards. A later call gets a new signal.
 */
export function createAgentCheckSignals({ onChanged, walletState }: AgentCheckSignalsArgs) {
  let current = new AbortController();
  let accountId = walletState.read().accountId;

  function abortCalls() {
    current.abort();
    current = new AbortController();
  }

  onChanged.addListener((changes, areaName) => {
    if (areaName !== 'session' || !(UNLOCKED_KEY in changes)) return;
    if (changes[UNLOCKED_KEY].newValue === undefined) abortCalls();
  });
  walletState.subscribe(() => {
    const next = walletState.read().accountId;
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
