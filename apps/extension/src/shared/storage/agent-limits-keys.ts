/**
 * Where the limits of the accounts lie (`background/cat21/agent-limits.ts`), in
 * `chrome.storage.local`. The service worker writes these keys; they begin anew when a
 * wallet is removed and when a new one is stored (`goesWithWallet`).
 */
export const AGENT_LIMITS_KEY = 'cat21:agent-limits';

/**
 * Says that `AGENT_LIMITS_KEY` is the only place the limits are read from. A key of
 * its own, so limits that are gone read as "cannot be read", never as "look
 * elsewhere". Its value is a new one each time the limits begin anew; it names no
 * account. The limits carry the value they belong to (`of`), and are read only under it.
 */
export const AGENT_LIMITS_MOVED_KEY = 'cat21:agent-limits-moved';

const AGENT_MODE_OFF_PREFIX = 'cat21:agent-mode-off:';

/**
 * Says for one account that agent mode is off, beside its limits and whatever they
 * say. A key of its own per account, so it is written without reading anything first
 * and stands beside limits that cannot be read. It wins over them until limits the
 * person saved were read back.
 */
export function agentModeOffKey(accountId: string): string {
  return `${AGENT_MODE_OFF_PREFIX}${accountId}`;
}

/** Whether a key of the local storage says something about the limits of an account. */
export function isAgentLimitsKey(name: string): boolean {
  return (
    name === AGENT_LIMITS_KEY ||
    name === AGENT_LIMITS_MOVED_KEY ||
    name.startsWith(AGENT_MODE_OFF_PREFIX)
  );
}

/**
 * The accounts agent mode is off for until the browser closes, whatever their stored
 * limits say, in `chrome.storage.session`.
 */
export const AGENT_MODE_OFF_KEY = 'cat21-agent-mode-off';

/** What both keys hold while no account has limits. */
export function noAgentLimits() {
  const mark = crypto.randomUUID();
  return {
    [AGENT_LIMITS_KEY]: { accounts: {}, toCheck: [], of: mark },
    [AGENT_LIMITS_MOVED_KEY]: mark,
  };
}
