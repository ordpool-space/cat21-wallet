import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentLockedDetail, agentWindowLockedSentence, isOpensAt } from './damaged-spend-record';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const RECORD = "spend-above-daily-cap: The wallet's record of what was spent is damaged";

function inWindow(end: string) {
  return `The wallet's record of what you spent today is damaged, so an agent cannot spend ${end}. You can do this yourself in the wallet.`;
}

afterEach(() => vi.unstubAllEnvs());

describe('what is said about a damaged spend ledger', () => {
  // Each time the first moment of a UTC day; the zones are ahead of UTC and behind it.
  describe.each([
    ['in winter', '2026-12-26', '26 December', '26 December, 01:00', '25 December, 19:00'],
    [
      'at the turn of the year',
      '2027-01-01',
      '1 January',
      '1 January, 01:00',
      '31 December, 19:00',
    ],
    ['before the clocks change', '2027-03-28', '28 March', '28 March, 01:00', '27 March, 20:00'],
    ['after the clocks changed', '2027-03-29', '29 March', '29 March, 02:00', '28 March, 20:00'],
    ['before they change there', '2027-03-14', '14 March', '14 March, 01:00', '13 March, 19:00'],
    ['after they changed there', '2027-03-15', '15 March', '15 March, 01:00', '14 March, 20:00'],
  ])('%s', (_label, day, inUtc, inBerlin, inNewYork) => {
    const opens = Date.parse(`${day}T00:00:00Z`);

    it.each([
      ['Europe/Berlin', inBerlin],
      ['America/New_York', inNewYork],
      ['UTC', `${inUtc}, 00:00`],
    ])('the person in %s reads the moment there, an agent in UTC', (zone, there) => {
      vi.stubEnv('TZ', zone);
      expect(agentWindowLockedSentence(opens, NOW)).toBe(inWindow(`until ${there}`));
      expect(agentWindowLockedSentence({ atLeast: opens }, NOW)).toBe(
        inWindow(`at least until ${there}`)
      );
      expect(agentLockedDetail(opens, NOW)).toBe(
        `${RECORD}. Agent spending is locked until ${inUtc}, 00:00 (UTC).`
      );
      expect(agentLockedDetail({ atLeast: opens }, NOW)).toBe(
        `${RECORD}. Agent spending is locked at least until ${inUtc}, 00:00 (UTC). Trying again before then does not help.`
      );
    });
  });

  it('a day far ahead carries its year', () => {
    expect(agentLockedDetail(Date.parse('2099-01-03T00:00:00Z'), NOW)).toContain(
      'until 3 January 2099, 00:00 (UTC).'
    );
  });

  it('names no moment while nothing is known', () => {
    expect(agentLockedDetail(null, NOW)).toBe(
      `${RECORD}, and a new one could not be stored yet, so nothing was signed.`
    );
    expect(agentWindowLockedSentence(null, NOW)).toBe(inWindow('for now'));
  });

  it.each([
    [5, true],
    [null, true],
    [{ atLeast: 5 }, true],
    [{ atLeast: '5' }, false],
    [{}, false],
    ['5', false],
    [undefined, false],
  ])('reads %j as an end: %s', (value, isEnd) => {
    expect(isOpensAt(value)).toBe(isEnd);
  });
});
