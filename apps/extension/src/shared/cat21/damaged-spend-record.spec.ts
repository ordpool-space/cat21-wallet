import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentLockedDetail, agentWindowLockedSentence } from './damaged-spend-record';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const OPENS = Date.parse('2026-12-26T00:00:00Z');

afterEach(() => vi.unstubAllEnvs());

describe('what is said about a damaged spend ledger', () => {
  it.each([
    ['Europe/Berlin', '26 December, 01:00'],
    ['America/New_York', '25 December, 19:00'],
    ['UTC', '26 December, 00:00'],
  ])('names day and time in %s', (zone, date) => {
    vi.stubEnv('TZ', zone);
    expect(agentLockedDetail(OPENS, NOW)).toBe(
      `spend-above-daily-cap: The wallet's record of what was spent is damaged. Agent spending is locked until ${date}.`
    );
    expect(agentWindowLockedSentence(OPENS, NOW)).toBe(
      `The wallet's record of what you spent today is damaged, so an agent cannot spend until ${date}. You can do this yourself in the wallet.`
    );
  });

  it('a day far ahead carries its year', () => {
    vi.stubEnv('TZ', 'UTC');
    expect(agentLockedDetail(Date.parse('2099-01-03T00:00:00Z'), NOW)).toContain(
      'until 3 January 2099, 00:00.'
    );
  });

  it('says "for now" while no day is stored', () => {
    expect(agentLockedDetail(null, NOW)).toBe(
      "spend-above-daily-cap: The wallet's record of what was spent is damaged. Agent spending is locked for now."
    );
    expect(agentWindowLockedSentence(null, NOW)).toBe(
      "The wallet's record of what you spent today is damaged, so an agent cannot spend for now. You can do this yourself in the wallet."
    );
  });
});
