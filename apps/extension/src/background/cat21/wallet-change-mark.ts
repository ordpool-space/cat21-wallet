import { AGENT_MODE_OFF_KEY, isAgentLimitsKey } from '@shared/storage/agent-limits-keys';
import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

const ROOT_KEY = 'persist:root';

interface WalletChangeMarkDeps {
  /** `chrome.storage.onChanged`. */
  onChanged: {
    addListener(listener: (changes: Record<string, unknown>, areaName: string) => void): void;
  };
  /** Counts the changes of the limits that only this service worker knows of, too. */
  limitsChanges(): number;
}

/**
 * A mark that is another one after every change of the stored wallet (accounts, network,
 * limits) and of its unlock. Whoever reads several of them compares the mark from before and
 * after: with the same one, all answers belong together.
 */
export function createWalletChangeMark({
  onChanged,
  limitsChanges,
}: WalletChangeMarkDeps): () => string {
  let changes = 0;
  onChanged.addListener((changed, areaName) => {
    const names = Object.keys(changed);
    const isOfWallet =
      areaName === 'local'
        ? names.some(name => name === ROOT_KEY || isAgentLimitsKey(name))
        : areaName === 'session' &&
          names.some(name => name === UNLOCK_ID_KEY || name === AGENT_MODE_OFF_KEY);
    if (isOfWallet) changes += 1;
  });
  return () => `${changes}:${limitsChanges()}`;
}
