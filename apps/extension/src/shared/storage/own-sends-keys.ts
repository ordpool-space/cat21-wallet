/**
 * The session entry with the transactions this wallet sent itself and does not know the
 * outcome of. Only the service worker reads and writes it (`own-sends.ts`), and it goes
 * with the wallet (`goes-with-wallet.ts`).
 */
export const OWN_SENDS_KEY = 'cat21:own-sends';

/**
 * The session entry with the newest signed transaction whose outcome is not known, so it can
 * be sent again. It belongs to one unlock and goes with it (`clearWalletSession`) and with
 * the wallet (`goes-with-wallet.ts`).
 */
export const SEND_AGAIN_KEY = 'cat21:send-again';
