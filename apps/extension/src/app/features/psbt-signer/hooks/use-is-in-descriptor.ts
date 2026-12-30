import { useMemo } from 'react';

import { compileWshDescriptor, findAccountKeyByPubkey } from '@leather.io/bitcoin';

import { useOwnPublicKeys } from './use-own-public-keys';

/** Whether a request's descriptor names our payment key (0/0), the one the wallet signs it with. */
export function useIsInDescriptor(descriptor: string | undefined): boolean {
  const { segwit } = useOwnPublicKeys();
  return useMemo(() => {
    if (!descriptor) return false;
    try {
      return !!findAccountKeyByPubkey(compileWshDescriptor(descriptor).keys, segwit);
    } catch {
      // A descriptor that cannot be read names nobody, and the request is refused.
      return false;
    }
  }, [descriptor, segwit]);
}
