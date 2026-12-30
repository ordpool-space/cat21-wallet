import type { AgentPolicy } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CAT21_LIMITS_PORT,
  asCat21LimitsRequest,
  askForLimits,
  askToSaveLimits,
  sayLimitsAreChecked,
} from './cat21-limits-messages';

const ACCOUNT = 'a1b2c3d4:0';
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const SAVE = { accountId: ACCOUNT, limits: LIMITS, openedWith: 'none' as const };

/** One connection whose other side answers with `answer`, closes, or says nothing. */
function connection(answer: { message: unknown } | 'closes' | 'silent') {
  const disconnect = vi.fn();
  const asked: unknown[] = [];
  const connect = vi.fn((_info: { name: string }) => {
    const hear: ((message: unknown) => void)[] = [];
    const closed: (() => void)[] = [];
    return {
      postMessage(message: unknown) {
        asked.push(message);
        if (answer === 'closes') closed.forEach(tell => tell());
        else if (answer !== 'silent') hear.forEach(tell => tell(answer.message));
      },
      disconnect,
      onMessage: { addListener: (tell: (message: unknown) => void) => void hear.push(tell) },
      onDisconnect: { addListener: (tell: () => void) => void closed.push(tell) },
    };
  });
  return { connect, disconnect, asked };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a request to the service worker', () => {
  it.each([
    [{ kind: 'read' }],
    [{ kind: 'checked', accountId: ACCOUNT }],
    [{ kind: 'turn-off', accountId: ACCOUNT }],
    [{ kind: 'save', ...SAVE }],
    [{ kind: 'save', ...SAVE, openedWith: LIMITS }],
  ])('%j is read as it is', request => {
    expect(asCat21LimitsRequest(request)).toEqual(request);
  });

  it.each([
    ['no record', 'read'],
    ['an unknown kind', { kind: 'remove', accountId: ACCOUNT }],
    ['no account', { kind: 'checked' }],
    ['no account to turn off', { kind: 'turn-off' }],
    ['no account id', { kind: 'checked', accountId: '__proto__' }],
    ['limits that cannot be read', { kind: 'save', ...SAVE, limits: { enabled: false } }],
    ['no word on what the form opened with', { kind: 'save', ...SAVE, openedWith: undefined }],
  ])('%s is no request', (_, message) => {
    expect(asCat21LimitsRequest(message)).toBeNull();
  });
});

describe('reading', () => {
  it('asks once over a connection of its own and closes it', async () => {
    const limits = { accounts: { [ACCOUNT]: LIMITS }, others: 'none', toCheck: [ACCOUNT] };
    const { connect, disconnect, asked } = connection({ message: limits });
    expect(await askForLimits(connect)).toEqual(limits);
    expect(connect).toHaveBeenCalledWith({ name: CAT21_LIMITS_PORT });
    expect(asked).toEqual([{ kind: 'read' }]);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a refusal', { message: { refused: 'limits-failed' } }],
    ['a closed connection', 'closes'],
  ] as const)('%s is a failure, never "no limits"', async (_, answer) => {
    const { connect, disconnect } = connection(answer);
    await expect(askForLimits(connect)).rejects.toThrow();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('ends after 10 s without an answer', async () => {
    vi.useFakeTimers();
    const { connect, disconnect } = connection('silent');
    const reading = expect(askForLimits(connect)).rejects.toThrow('10000 ms');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await reading;
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('saving', () => {
  it.each([
    [{ outcome: 'stored' }],
    [{ outcome: 'changed', stored: LIMITS }],
    [{ outcome: 'old-limits-apply' }],
    [{ outcome: 'agent-mode-stays-off' }],
    [{ outcome: 'saved-agent-mode-stays-off' }],
    [{ outcome: 'saved-agent-mode-off-for-now' }],
    [{ outcome: 'agent-mode-off-for-now' }],
    [{ outcome: 'agent-mode-off-may-not-last' }],
    [{ outcome: 'limits-not-checked' }],
    [{ outcome: 'agent-mode-not-checked' }],
  ])('answers %j', async message => {
    const { connect, asked } = connection({ message });
    expect(await askToSaveLimits(connect, SAVE)).toEqual(message);
    expect(asked).toEqual([{ kind: 'save', ...SAVE }]);
  });

  it.each([
    [{ refused: 'invalid-request' }],
    [{ outcome: 'something else' }],
    [{ outcome: 'changed', stored: { enabled: true } }],
    [null],
  ])('%j is no answer, never "stored"', async message => {
    await expect(askToSaveLimits(connection({ message }).connect, SAVE)).rejects.toThrow();
  });

  it('ends after 45 s without an answer', async () => {
    vi.useFakeTimers();
    const saving = expect(askToSaveLimits(connection('silent').connect, SAVE)).rejects.toThrow(
      '45000 ms'
    );
    await vi.advanceTimersByTimeAsync(45_000);
    await saving;
  });
});

it('the request to check the limits is closed only by a stored answer', async () => {
  const { connect, asked } = connection({ message: { outcome: 'stored' } });
  await sayLimitsAreChecked(connect, ACCOUNT);
  expect(asked).toEqual([{ kind: 'checked', accountId: ACCOUNT }]);
  const refused = connection({ message: { refused: 'limits-failed' } });
  await expect(sayLimitsAreChecked(refused.connect, ACCOUNT)).rejects.toThrow();
});
