import { useEffect } from 'react';

import { getAddressScanService } from '@leather.io/services';

import { useAccountAddresses } from '@app/services/accounts/use-account-addresses';
import { useCurrentAccountId } from '@app/store/accounts/account';

/* HACK -- Cat21: the active account's address reads go first. */

/**
 * Names the active account's descriptors to the address scan, so their
 * requests wait in the limiter's `active` lane, ahead of the scans of
 * accounts the switcher or the recipient list reads. Follows every account
 * switch.
 */
export function useActiveAccountScansFirst(): void {
  const account = useAccountAddresses(useCurrentAccountId());
  const nativeSegwit = account.bitcoin?.nativeSegwitDescriptor;
  const taproot = account.bitcoin?.taprootDescriptor;
  useEffect(() => {
    getAddressScanService().setActiveDescriptors(
      [nativeSegwit, taproot].filter((descriptor): descriptor is string => !!descriptor)
    );
  }, [nativeSegwit, taproot]);
}
