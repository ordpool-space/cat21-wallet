import { useState } from 'react';

import type { OwnedUtxo } from '@leather.io/models';
import { coinSats } from '@leather.io/services';
import { useOnMount } from '@leather.io/ui';

import {
  type HeldBackSats,
  outpointOf,
} from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';

import { catFunding } from './cat21-rpc-deps.helper';
import { fundingSetKey } from './funding-set-key';

/** The dialog's own read; `failed` keeps when the set was last read before it. */
type FreshRead = 'reading' | 'fresh' | { failedAfter: number };

interface FreshFundingUtxos {
  /** True until the dialog's own read of the coin set has landed. */
  loading: boolean;
  /** The read failed (the fetch, or dropping the cached answers), so there is no fresh set. */
  readFailed: boolean;
  /** `fundingSetKey` of the spendable set. */
  setKey: string;
  /** The free coins at the account's other addresses, which cannot pay a cat action; none until read. */
  otherAddressCoins: OwnedUtxo[];
  /** The sats kept back at the payment address, by cause. */
  heldBack: HeldBackSats;
  /** The free coins at the payment address, as `<txid>:<vout>`. */
  freeCoins: string[];
  /** The coins behind `heldBack.protectedSats`, as `<txid>:<vout>`. */
  catCoins: string[];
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
export function useFreshFundingUtxos(paymentAddress: string): FreshFundingUtxos {
  const { isLoading, isError, readAt, utxos, refetchUtxos } = useCurrentNativeSegwitUtxos();
  const [read, setRead] = useState<FreshRead>('reading');

  useOnMount(() => {
    refetchUtxos().then(
      () => setRead('fresh'),
      () => setRead({ failedAfter: readAt })
    );
  });

  // A failed fetch leaves the query in error (refetch does not reject); a
  // failed cache clear rejects. Both are a read that did not land, until a later one does.
  const loading = read === 'reading' || (isLoading && !isError);
  const rejected = typeof read === 'object' && read.failedAfter === readAt;
  const readFailed = rejected || (read !== 'reading' && isError);
  const funding = catFunding(utxos, paymentAddress);
  const coins = funding.coins.map(outpointOf);
  const available = new Set(utxos.available.map(outpointOf));
  const unchecked = new Set(utxos.unchecked.map(({ utxo }) => outpointOf(utxo)));
  const { protectedSats, uncheckedSats } = coinSats(utxos, paymentAddress);
  return {
    loading,
    readFailed,
    setKey: fundingSetKey(funding.coins),
    otherAddressCoins: loading || readFailed ? [] : funding.otherAddressCoins,
    heldBack: { protectedSats, uncheckedSats },
    freeCoins: coins.filter(coin => available.has(coin)),
    catCoins: coins.filter(coin => !available.has(coin) && !unchecked.has(coin)),
  };
}
