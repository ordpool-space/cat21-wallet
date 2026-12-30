import type { AccountLimits } from '@shared/cat21/agent-limits';
import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';

import { createAgentLimits } from '@background/cat21/agent-limits';
import { createOneAtATime } from '@background/cat21/one-at-a-time';

/**
 * The service worker's reader of the spending limits, over a storage that holds
 * `accounts` as it is at each read, whatever its entries are.
 */
export function limitsInStorage(
  accounts: () => unknown
): (accountId: string) => Promise<AccountLimits> {
  const limits = createAgentLimits({
    local: {
      get: () =>
        Promise.resolve({
          // As storage gives it back: a copy, without parts that are undefined.
          [AGENT_LIMITS_KEY]: JSON.parse(
            JSON.stringify({ accounts: accounts(), toCheck: [], of: 'first' })
          ),
          [AGENT_LIMITS_MOVED_KEY]: 'first',
        }),
      set: () => Promise.reject(new Error('nothing is stored here')),
    },
    session: {
      get: () => Promise.resolve({}),
      set: () => Promise.reject(new Error('nothing is stored here')),
    },
    oneAtATime: createOneAtATime(),
    accountsWithSpend: () => Promise.resolve([]),
  });
  return accountId => limits.readFor(accountId);
}
