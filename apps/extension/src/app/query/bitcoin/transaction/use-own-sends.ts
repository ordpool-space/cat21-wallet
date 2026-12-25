import { useEffect, useMemo } from 'react';

import { useQuery } from '@tanstack/react-query';

import {
  type ShownWallet,
  askOpenSends,
  closeLine,
  sendAgainOverPort,
} from '@shared/cat21/send-messages';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out. */
const openSendsQuery = 'cat21-ord-open-sends';

/** How often the network is asked again while Home is open and visible. */
export const LOOK_AGAIN_MS = 60_000;

export function connect(info: { name: string }) {
  return chrome.runtime.connect(info);
}

/** The account and the network this window shows, as the service worker is asked for them. */
export function useShownWallet(): ShownWallet {
  const accountId = accountIdToSliceKey(useCurrentAccountId());
  const { id: networkId } = useCurrentNetwork();
  return useMemo(() => ({ accountId, networkId }), [accountId, networkId]);
}

/** Calls `readAgain` when the service worker writes the records, at every step of a send. */
export function useOnSendRecordsChange(readAgain: () => unknown) {
  useEffect(() => {
    function followRecords(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === 'session' && Object.hasOwn(changes, OWN_SENDS_KEY)) void readAgain();
    }
    chrome.storage.onChanged.addListener(followRecords);
    return () => chrome.storage.onChanged.removeListener(followRecords);
  }, [readAgain]);
}

/** The sends of the account shown whose outcome is not known, asked again while it is shown. */
export function useOpenSends() {
  const wallet = useShownWallet();
  const { data, error, refetch } = useQuery({
    queryKey: [openSendsQuery, wallet],
    queryFn: () => askOpenSends(connect, wallet),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    // The service worker answers, also while the browser is offline.
    networkMode: 'always',
    refetchInterval: LOOK_AGAIN_MS,
    refetchIntervalInBackground: false,
  });

  useOnSendRecordsChange(refetch);

  return {
    lines: data ?? [],
    isUnreadable: error !== null,
    readAgain: () => void refetch(),
    sendAgain: (txid: string) => sendAgainOverPort(connect, wallet, txid),
    close: (txid: string) => closeLine(connect, wallet, txid),
  };
}
