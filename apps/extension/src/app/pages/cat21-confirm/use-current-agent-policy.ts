import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useStore } from 'react-redux';

import type { AgentPolicy } from 'ordpool-sdk/core';
import { isDeepEqual } from 'remeda';

import type { RootState } from '@app/store';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { accountIdToSliceKey } from '@app/store/agent-policy/agent-policy.hooks';
import { selectAgentPolicyForAccount } from '@app/store/agent-policy/agent-policy.selectors';
import { decodeAgentPolicy, namesNoPolicy } from '@background/cat21/decode-agent-policy';

import { useWindowReturn } from './use-window-return';

const ROOT_KEY = 'persist:root';

/** A policy read from storage, and the one this page's store held at that moment. */
interface StoredPolicy {
  policy: AgentPolicy | undefined;
  accountKey: string;
  storePolicy: AgentPolicy | undefined;
}

/**
 * The current account's agent policy as it is now, or undefined when it has
 * none. Every extension page keeps its own copy of the wallet's state, so a
 * limit changed in another window reaches this page through storage only: when
 * storage says it changed, and when the person comes back to this window. The
 * later of the page's own policy and the stored one counts. A stored state that
 * cannot be read changes nothing; one that names no policy for the account
 * removes the limits (`namesNoPolicy`). It is read here and never put into the
 * page's store, which would write the page's older state back over it.
 */
export function useCurrentAgentPolicy(): AgentPolicy | undefined {
  const store = useStore<RootState>();
  const accountKey = accountIdToSliceKey(useCurrentAccountId());
  const readStorePolicy = useCallback(
    () => selectAgentPolicyForAccount(store.getState(), accountKey),
    [store, accountKey]
  );
  const storePolicy = useSyncExternalStore(store.subscribe, readStorePolicy);
  const [stored, setStored] = useState<StoredPolicy | null>(null);

  const takeRoot = useCallback(
    (root: unknown) => {
      const policy = decodeAgentPolicy(root, accountKey) ?? undefined;
      if (policy === undefined && !namesNoPolicy(root, accountKey)) return;
      setStored(last =>
        last?.accountKey === accountKey && isDeepEqual(last.policy, policy)
          ? { ...last, storePolicy: readStorePolicy() }
          : { policy, accountKey, storePolicy: readStorePolicy() }
      );
    },
    [accountKey, readStorePolicy]
  );

  useEffect(() => {
    function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === 'local' && ROOT_KEY in changes) takeRoot(changes[ROOT_KEY].newValue);
    }
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [takeRoot]);

  useWindowReturn(() => {
    // A read that fails leaves the policy as it is; the booking before the
    // signature reads the stored one again.
    void chrome.storage.local.get(ROOT_KEY).then(items => takeRoot(items[ROOT_KEY]));
  });

  const current =
    stored?.accountKey === accountKey && stored.storePolicy === storePolicy
      ? stored.policy
      : storePolicy;
  return isDeepEqual(current, storePolicy) ? storePolicy : current;
}
