import { useMemo } from 'react';

import type { MadeFor, SignedFor } from '@shared/cat21/signed-for';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { useAppRequestedNetworkId } from '@app/store/networks/networks.hooks';
import { useCurrentNetworkId } from '@app/store/networks/networks.selectors';
import { useHasSwitchedAccounts } from '@app/store/ui/ui.hooks';

import { initialSearchParams } from './initial-search-params';

/** The account, by the fingerprint of its key and its index, and the network in this window. */
export function useMadeFor(): MadeFor {
  const { fingerprint, accountIndex } = useCurrentAccountId();
  const networkId = String(useCurrentNetworkId());
  return useMemo(
    () => ({ accountId: `${fingerprint}:${accountIndex}`, networkId }),
    [accountIndex, fingerprint, networkId]
  );
}

/**
 * The same for a signature, with what the request of a site named in the window's address. The
 * account it named counts until the person switches to another one, as in `selectCurrentAccount`.
 */
export function useSignedFor(): SignedFor {
  const madeFor = useMadeFor();
  const isNetworkNamedBySite = useAppRequestedNetworkId() !== undefined;
  const { hasSwitched } = useHasSwitchedAccounts();
  return useMemo(
    () => ({
      ...madeFor,
      isAccountNamedByRequest:
        !hasSwitched &&
        (initialSearchParams.has('accountIndex') || initialSearchParams.has('fingerprint')),
      isNetworkNamedBySite,
    }),
    [hasSwitched, isNetworkNamedBySite, madeFor]
  );
}
