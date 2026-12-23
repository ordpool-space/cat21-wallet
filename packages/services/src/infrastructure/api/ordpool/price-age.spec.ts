import { isPriceCurrent, msUntilNextPriceRead, msUntilPriceExpires } from './price-age';

/* HACK -- Cat21: how old a price may be and when it is asked for again. The
   present time is an input, so no test waits. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const price = { time: 1_795_878_000 };
const takenAt = price.time * 1000;

describe('a price counts for three hours from its own time', () => {
  it.each([
    ['when it was taken', 0, true],
    ['at three hours', 3 * HOUR, true],
    ['a millisecond later', 3 * HOUR + 1, false],
    ['a day later', 24 * HOUR, false],
  ])('%s', (_when, age, current) => {
    expect(isPriceCurrent(price, takenAt + age)).toBe(current);
  });

  it('says how long it still counts', () => {
    expect(msUntilPriceExpires(price, takenAt + HOUR)).toBe(2 * HOUR + 1);
    expect(msUntilPriceExpires(price, takenAt + 3 * HOUR + 1)).toBe(0);
  });
});

describe('when the price is asked for again', () => {
  const answeredAt = takenAt;

  it.each([
    ['right after an answer', 0, 10 * MINUTE],
    ['four minutes after it', 4 * MINUTE, 6 * MINUTE],
    ['ten minutes after it', 10 * MINUTE, 0],
    ['an hour after it', HOUR, 0],
  ])('%s', (_when, age, wait) => {
    expect(msUntilNextPriceRead({ answeredAt, failedAt: null }, answeredAt + age)).toBe(wait);
  });

  it.each([
    ['right after a failure', 0, MINUTE],
    ['forty seconds after it', 40_000, 20_000],
    ['a minute after it', MINUTE, 0],
  ])('%s', (_when, age, wait) => {
    const failedAt = answeredAt + HOUR;
    expect(msUntilNextPriceRead({ answeredAt, failedAt }, failedAt + age)).toBe(wait);
  });

  it('with no answer yet, at once', () => {
    expect(msUntilNextPriceRead({ answeredAt: 0, failedAt: null }, takenAt)).toBe(0);
  });

  it('waits no longer than that when the device clock was set back', () => {
    expect(msUntilNextPriceRead({ answeredAt, failedAt: null }, answeredAt - HOUR)).toBe(
      10 * MINUTE
    );
  });
});
