/**
 * The `chrome.storage.local` key of the agent's spend ledger
 * (`background/cat21/spend-ledger.ts`). Shared so that sign-out
 * (`clearChromeStorage`) can keep it: a total that a sign-out cleared would let
 * the same seed, imported again the same day, start at zero.
 */
export const SPEND_LEDGER_KEY = 'cat21:spend-ledger';
