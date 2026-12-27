import { useEffect } from 'react';

import { isRequestWindow } from '@app/common/request-window';
import { mainnetBitcoinClient } from '@app/query/bitcoin/clients/mainnet-bitcoin-client';
import { useAppDispatch } from '@app/store';
import { finishAccountSearch } from '@app/store/chains/stx-chain.actions';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';

/**
 * Once the wallet is unlocked, the search for the accounts of a restored wallet that has not
 * ended is made up for. Not in the window of a request, which answers that request alone.
 */
export function useFinishAccountSearch() {
  const dispatch = useAppDispatch();
  const isUnlocked = useHasActiveInMemoryWalletSecretKey();

  useEffect(() => {
    if (!isUnlocked || isRequestWindow()) return;
    void dispatch(finishAccountSearch(mainnetBitcoinClient));
  }, [dispatch, isUnlocked]);
}
