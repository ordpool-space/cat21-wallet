import { expect } from 'vitest';

import { AGENT_LIMITS_KEY, AGENT_LIMITS_MOVED_KEY } from '@shared/storage/agent-limits-keys';

/** What a wallet that went leaves of its spending limits: none, and that they begin anew. */
export const freshLimits: Record<string, unknown> = {
  [AGENT_LIMITS_KEY]: { accounts: {}, toCheck: [], of: expect.any(String) },
  [AGENT_LIMITS_MOVED_KEY]: expect.any(String),
};
