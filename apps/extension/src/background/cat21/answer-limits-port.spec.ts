import type { AgentPolicy } from 'ordpool-sdk/core';
import { beforeEach, expect, it, vi } from 'vitest';

import { answerCat21LimitsPort } from './answer-limits-port';

const ACCOUNT = 'a1b2c3d4:0';
const OWN_PAGE = { id: 'own' };
const LIMITS: AgentPolicy = {
  enabled: true,
  maxSpendPerActionSats: 100_000,
  dailyCapSats: 500_000,
  maxFeeRateSatPerVbyte: 50,
  floorPriceSatsPerCat: 21_000,
  allowedCounterparties: [],
  allowedOperations: ['cat21_mint'],
};
const READ = { accounts: { [ACCOUNT]: LIMITS }, others: 'none' as const, toCheck: [] };
const SAVE = { kind: 'save', accountId: ACCOUNT, limits: LIMITS, openedWith: 'none' };

const limits = {
  read: vi.fn(() => Promise.resolve(READ)),
  save: vi.fn(() => Promise.resolve({ outcome: 'stored' as const })),
  turnOff: vi.fn(() => Promise.resolve({ outcome: 'stored' as const })),
  checked: vi.fn(() => Promise.resolve()),
};

/** The answer to `message` from `sender`. */
function ask(message: unknown, sender: unknown = OWN_PAGE): Promise<unknown> {
  return new Promise(resolve => {
    answerCat21LimitsPort(
      {
        sender,
        postMessage: resolve,
        onMessage: { addListener: hear => hear(message) },
      },
      { isOwnPage: from => from === OWN_PAGE, limits }
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

it('answers a page of the wallet with what was read', async () => {
  expect(await ask({ kind: 'read' })).toEqual(READ);
});

it('saves with what the form was opened with, and answers what the save came to', async () => {
  expect(await ask(SAVE)).toEqual({ outcome: 'stored' });
  expect(limits.save).toHaveBeenCalledWith(ACCOUNT, LIMITS, 'none');
});

it('turns agent mode off for the one account', async () => {
  expect(await ask({ kind: 'turn-off', accountId: ACCOUNT })).toEqual({ outcome: 'stored' });
  expect(limits.turnOff).toHaveBeenCalledWith(ACCOUNT);
  expect(limits.save).not.toHaveBeenCalled();
});

it('says "stored" to a closed request to check only once that is stored', async () => {
  expect(await ask({ kind: 'checked', accountId: ACCOUNT })).toEqual({ outcome: 'stored' });
  expect(limits.checked).toHaveBeenCalledWith(ACCOUNT);
  limits.checked.mockRejectedValueOnce(new Error('full'));
  expect(await ask({ kind: 'checked', accountId: ACCOUNT })).toEqual({ refused: 'limits-failed' });
});

it.each([
  { kind: 'read' },
  SAVE,
  { kind: 'turn-off', accountId: ACCOUNT },
  { kind: 'checked', accountId: ACCOUNT },
])('a sender that is no page of the wallet gets nothing: %j', async message => {
  expect(await ask(message, { id: 'a site' })).toEqual({ refused: 'sender-refused' });
  expect(limits.read).not.toHaveBeenCalled();
  expect(limits.save).not.toHaveBeenCalled();
  expect(limits.turnOff).not.toHaveBeenCalled();
  expect(limits.checked).not.toHaveBeenCalled();
});

it('a request of another shape saves nothing', async () => {
  expect(await ask({ ...SAVE, limits: { enabled: true } })).toEqual({ refused: 'invalid-request' });
  expect(limits.save).not.toHaveBeenCalled();
});

it('a failure underneath is answered, not left open', async () => {
  limits.read.mockRejectedValueOnce(new Error('no answer'));
  expect(await ask({ kind: 'read' })).toEqual({ refused: 'limits-failed' });
});
