import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_REQUEST_MS,
  agentNoLongerWaits,
  isAgentRequestOver,
  msToEndOfAgentRequest,
  requestOverText,
} from './agent-request-end';

const ARRIVED = 1_700_000_000_000;

describe('the end of a request of an agent', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: ARRIVED });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is 50 seconds after its call arrived', () => {
    expect(AGENT_REQUEST_MS).toBe(50_000);
    vi.setSystemTime(ARRIVED + 49_999);
    expect(isAgentRequestOver(ARRIVED)).toBe(false);
    vi.setSystemTime(ARRIVED + 50_000);
    expect(isAgentRequestOver(ARRIVED)).toBe(true);
  });

  it('is waited for until it is surely there, and not at all once it is', () => {
    expect(msToEndOfAgentRequest(ARRIVED)).toBe(50_001);
    vi.setSystemTime(ARRIVED + 90_000);
    expect(msToEndOfAgentRequest(ARRIVED)).toBe(1);
  });
});

describe('what is said of a request that is over', () => {
  it.each([
    ['mint', 'sent'],
    ['transfer', 'sent'],
    ['accept_bid', 'sent'],
    ['place_bid', 'published'],
    ['create_ask', 'published'],
  ])('%s: that nothing was %s', (action, left) => {
    expect(agentNoLongerWaits(action)).toBe(
      `The agent is no longer waiting for this request, so nothing was ${left}. Ask the agent to try again if you still want this.`
    );
    expect(requestOverText('a person', action)).toBe(
      `The person did not answer in time, so nothing was ${left} for this request. Ask them before you call again.`
    );
    expect(requestOverText('nobody', action)).toBe(
      `The time for this request ran out, so nothing was ${left} for it. You may call again.`
    );
  });
});
