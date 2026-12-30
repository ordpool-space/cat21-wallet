/**
 * How long a request of an agent can be carried out, counted from the moment its call arrived.
 * The MCP host waits 60 seconds for the answer (`MUTATION_TIMEOUT_MS`), so the agent still
 * hears what became of it.
 * @knipignore -- used in this file; exported for its specs.
 */
export const AGENT_REQUEST_MS = 50_000;

/** Whether the time of a request is up. One without a time of arrival never ends. */
export function isAgentRequestOver(arrivedAt: number): boolean {
  return Date.now() >= arrivedAt + AGENT_REQUEST_MS;
}

/** How long to wait for the end: a timer can fire a millisecond early. */
export function msToEndOfAgentRequest(arrivedAt: number): number {
  return Math.max(0, arrivedAt + AGENT_REQUEST_MS - Date.now()) + 1;
}

/** A bid and an ask go to the orderbook, everything else to the network. */
function leavesAs(action: string | null): 'published' | 'sent' {
  return action === 'place_bid' || action === 'create_ask' ? 'published' : 'sent';
}

/** What a window says once its agent no longer waits and surely nothing left. */
export function agentNoLongerWaits(action: string | null): string {
  return `The agent is no longer waiting for this request, so nothing was ${leavesAs(action)}. Ask the agent to try again if you still want this.`;
}

/** What an agent hears of a request that is over, only where surely nothing left for it. */
export function requestOverText(asked: 'a person' | 'nobody', action: string | null): string {
  return asked === 'a person'
    ? `The person did not answer in time, so nothing was ${leavesAs(action)} for this request. Ask them before you call again.`
    : `The time for this request ran out, so nothing was ${leavesAs(action)} for it. You may call again.`;
}
