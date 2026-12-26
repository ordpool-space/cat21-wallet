/* HACK -- Cat21: the head of the account coin query's key, in a module of
   its own so "Try again" (`useRetryBtcReads`) and its spec read the same
   name without loading the coin services. */
export const accountUtxosQueryKeyHead = 'utxos-service-get-account-utxos';
