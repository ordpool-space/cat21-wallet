/**
 * The entry in `chrome.storage.session` that says the wallet is unlocked. It is
 * written and removed in one step with the session key, so the background learns
 * that the key is there without reading it.
 */
export const UNLOCKED_KEY = 'walletUnlocked';
