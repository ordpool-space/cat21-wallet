import { useCallback, useEffect } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { askForLimits } from '@shared/cat21-limits-messages';
import { type AccountLimits, limitsOf } from '@shared/cat21/agent-limits';
import {
  AGENT_LIMITS_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';

const LIMITS_QUERY = ['cat21-agent-limits'];

/** What a page knows of one account's spending limits. */
type ShownLimits =
  | { state: 'checking' }
  | { state: 'not-read' }
  | {
      state: 'read';
      limits: AccountLimits;
      /** The person is asked to check these limits. */
      isToCheck: boolean;
    };

/** A connection from this page to the service worker. */
export function connectForLimits(info: { name: string }) {
  return chrome.runtime.connect(info);
}

/**
 * The spending limits of `accountId` as the service worker read them from storage.
 * `read` needs an answer to this page: a cached one is no answer. While a page is open
 * it reads again after every change, and goes by the last answer until the next is in;
 * the stored limits decide right before a signature or a publication (`createLimitsGate`,
 * and the booking for what is spent). A read that fails is `not-read`, never "no limits".
 */
export function useAgentLimits(accountId: string): {
  shown: ShownLimits;
  readAgain(): void;
} {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: LIMITS_QUERY,
    queryFn: () => askForLimits(connectForLimits),
    staleTime: 0,
    // The service worker is asked, not the network, and a failure is said at once.
    networkMode: 'always',
    retry: false,
  });

  useEffect(() => {
    function onChanged(changes: Record<string, unknown>, area: string) {
      const isLimits =
        (area === 'local' &&
          [AGENT_LIMITS_KEY, agentModeOffKey(accountId)].some(key =>
            Object.hasOwn(changes, key)
          )) ||
        (area === 'session' && Object.hasOwn(changes, AGENT_MODE_OFF_KEY));
      if (isLimits) void queryClient.invalidateQueries({ queryKey: LIMITS_QUERY });
    }
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, [queryClient, accountId]);

  const { data, isError, isFetching, isFetchedAfterMount, refetch } = query;
  const readAgain = useCallback(() => void refetch(), [refetch]);

  function shown(): ShownLimits {
    if (!isFetchedAfterMount || (isError && isFetching)) return { state: 'checking' };
    if (isError || !data) return { state: 'not-read' };
    return {
      state: 'read',
      limits: limitsOf(data, accountId),
      isToCheck: data.toCheck.includes(accountId),
    };
  }
  return { shown: shown(), readAgain };
}
