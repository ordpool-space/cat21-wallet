/** What a person reads about the second copy of the wallet (`shared/storage/wallet-copy.ts`). */

/** In place of every page: two different wallets, or the stored one is on the list of those gone. */
export const walletNotMatchingText =
  'The stored wallet does not match our records, so we stopped. Nothing was changed. Make sure you have your Secret Key, then ask for help on our issues page. Never send anyone your Secret Key.';
/** In place of every page: the stored wallet is damaged or gone, and the copy gives no answer. */
export const walletNotReadText =
  'Your wallet could not be read. We did not delete it. Close the browser completely and open it again. If this message stays, restore your wallet with your Secret Key.';
/** Beside the open wallet, when only its copy gives no answer. */
export const copyNotReadText =
  'The safety copy of your wallet could not be read. Make sure you have your Secret Key written down.';
/** In place of every page: no wallet is stored, nothing says why, and the copy gives no answer. */
export const noWalletKnownText =
  "The wallet's storage could not be read, so we stopped. Nothing was changed. Close the browser completely and open it again. If you had a wallet here, keep your Secret Key ready.";
export const noWalletKnownTick = 'I have no wallet here, or I have its Secret Key.';
/** Beside the open wallet, once it was brought back from its copy. */
export const walletCameBackText =
  'Your wallet was restored from its safety copy. Agent mode is off. Check your settings and your agent spending limits. If an account is missing, add it again: it comes back with the same address.';

/** Refused for the copy, and nothing was changed. */
export const passwordNotChangedText =
  "Your password was not changed, because the wallet's safety copy could not be updated. Close the browser completely, open it again and try once more.";
export const walletNotReplacedText =
  'Your wallet was not replaced, because its safety copy could not be updated. Close the browser completely, open it again and try once more.';
