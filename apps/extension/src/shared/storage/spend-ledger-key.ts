/**
 * The `chrome.storage.local` key of the agent's spend ledger
 * (`background/cat21/spend-ledger.ts`). Shared so that sign-out
 * (`clearChromeStorage`) can keep it: a total that a sign-out cleared would let
 * the same seed, imported again the same day, start at zero.
 */
export const SPEND_LEDGER_KEY = 'cat21:spend-ledger';

/**
 * The `chrome.storage.local` key beside it that says since when the ledger is damaged:
 * `{ day }`, or `{ day: null }` once a new ledger has begun. Sign-out keeps it for the
 * same reason.
 */
export const SPEND_LEDGER_DAMAGED_KEY = 'cat21:spend-ledger-damaged';
