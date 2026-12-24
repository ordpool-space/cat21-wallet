import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

const ROOT_KEY = 'persist:root';

interface WalletChangeMarkDeps {
  /** `chrome.storage.onChanged`. */
  onChanged: {
    addListener(listener: (changes: Record<string, unknown>, areaName: string) => void): void;
  };
}

/**
 * A mark that is another one after every change of the stored wallet (accounts, network,
 * limits) and of its unlock. Whoever reads several of them compares the mark from before and
 * after: with the same one, all answers belong together.
 */
export function createWalletChangeMark({ onChanged }: WalletChangeMarkDeps): () => number {
  let changes = 0;
  onChanged.addListener((changed, areaName) => {
    if (areaName === 'local' && ROOT_KEY in changed) changes += 1;
    if (areaName === 'session' && UNLOCK_ID_KEY in changed) changes += 1;
  });
  return () => changes;
}
