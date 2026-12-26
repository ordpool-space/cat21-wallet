import { useState } from 'react';

import { useOnMount } from '@leather.io/ui';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import type { WalletFundingUtxo } from '@background/cat21/cat21-rpc.service';

import { catFundingCoins } from './cat21-rpc-deps.helper';
import { fundingSetKey } from './funding-set-key';

type FreshRead = 'reading' | 'fresh' | 'failed';

export interface FreshFundingUtxos {
  /** True until the dialog's own read of the coin set has landed. */
  loading: boolean;
  /** The read failed (the fetch, or dropping the cached answers), so there is no fresh set. */
  readFailed: boolean;
  /** Whether a transaction of this wallet holds coins that would pay otherwise. */
  held: HeldAs | null;
  /** Those coins. */
  heldCoins: WalletFundingUtxo[];
  /** `fundingSetKey` of the spendable set. */
  setKey: string;
}

/**
 * The native-segwit coin set a confirm dialog funds from, read fresh when the
 * dialog opens. The set is cached twice (React Query and the HTTP cache, about
 * ten seconds each), and the account's pending transactions are only removed
 * from it on a fresh read; a dialog opened right after a broadcast would
 * otherwise offer a coin that transaction already spends, and a transaction
 * built on it replaces our own pending one when it pays more (our
 * transactions signal RBF). So the dialog drops both caches, reads again, and
 * reports loading until that read is in.
 */
export function useFreshFundingUtxos(): FreshFundingUtxos {
  const { isLoading, isError, utxos, refetchUtxos } = useCurrentNativeSegwitUtxos();
  const [read, setRead] = useState<FreshRead>('reading');

  useOnMount(() => {
    refetchUtxos().then(
      () => setRead('fresh'),
      () => setRead('failed')
    );
  });

  // A failed fetch leaves the query in error (refetch does not reject); a
  // failed cache clear rejects. Both are a read that did not land.
  return {
    loading: read === 'reading' || (isLoading && !isError),
    readFailed: read === 'failed' || (read === 'fresh' && isError),
    held: utxos.held ?? null,
    heldCoins: (utxos.heldCoins ?? []).map(({ txid, vout, value }) => ({ txid, vout, value })),
    setKey: fundingSetKey(catFundingCoins(utxos)),
  };
}
