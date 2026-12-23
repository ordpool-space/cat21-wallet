import { useCallback } from 'react';

import { sendOverPort } from '@shared/cat21/send-messages';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';
import { useAppRequestedNetworkId } from '@app/store/networks/networks.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';
import { unlockIdOf } from '@app/store/unlock-id';

/**
 * The one way a window sends a bitcoin transaction: the service worker checks,
 * notes and sends it. `replacedTxid` names the transaction whose coins this one
 * spends again on purpose.
 */
export function useSendTransaction() {
  const accountId = accountIdToSliceKey(useCurrentAccountId());
  const { id: networkId } = useCurrentNetwork();
  const isNetworkNamedBySite = useAppRequestedNetworkId() !== undefined;

  return useCallback(
    (rawTx: string, { replacedTxid = null }: { replacedTxid?: string | null } = {}) =>
      sendOverPort(info => chrome.runtime.connect(info), {
        rawTx,
        accountId,
        unlockId: unlockIdOf(rawTx),
        networkId,
        isNetworkNamedBySite,
        replacedTxid,
      }),
    [accountId, isNetworkNamedBySite, networkId]
  );
}
