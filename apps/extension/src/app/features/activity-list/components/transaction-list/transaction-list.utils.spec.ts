import dayjs from 'dayjs';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import type { TransactionListBitcoinTx } from './transaction-list.model';
import { createTxDateFormatList } from './transaction-list.utils';

/* HACK -- Cat21: the cases cover bitcoin transactions, the only ones in the list. */

// Pin "now" to a safe-from-tz-boundaries instant (mid-morning UTC, which
// is the same calendar day in every IANA-named tz). Without this, the
// "Today"/"Yesterday" assertions flake whenever the host clock crosses
// UTC midnight while the system tz offset shifts the local calendar day —
// the test computes `today = new Date().toISOString()` (UTC) while the
// production code under test formats the same instant via local-tz
// dayjs.tz(), and the two day strings disagree.
const FROZEN_NOW = new Date('2026-06-15T12:00:00Z');

function createFakeTx(blockTime: number, blockHeight?: number) {
  return {
    blockchain: 'bitcoin',
    transaction: {
      status: { confirmed: true, block_time: blockTime, block_height: blockHeight },
    },
  } as TransactionListBitcoinTx;
}

describe(createTxDateFormatList.name, () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_NOW);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  test('grouping by date', () => {
    const earlierTx = createFakeTx(666020883);
    const laterTx = createFakeTx(666020884);
    expect(createTxDateFormatList([earlierTx, laterTx])).toEqual([
      {
        date: '1991-02-08',
        displayDate: 'Feb 8th, 1991',
        txs: [laterTx, earlierTx],
      },
    ]);
  });

  test('puts the newest day on top and the highest block on top of its day', () => {
    const day = 86_400;
    const older = createFakeTx(666020883, 100);
    const lowerBlock = createFakeTx(666020883 + day, 101);
    const higherBlock = createFakeTx(666020883 + day, 102);
    const result = createTxDateFormatList([older, lowerBlock, higherBlock]);
    expect(result.map(({ date, txs }) => ({ date, txs }))).toEqual([
      { date: '1991-02-09', txs: [higherBlock, lowerBlock] },
      { date: '1991-02-08', txs: [older] },
    ]);
  });

  test('relative dates todays date', () => {
    const today = new Date().toISOString();
    const result = createTxDateFormatList([createFakeTx(dayjs().unix())]);
    expect(result[0].date).toEqual(today.split('T')[0]);
    expect(result[0].displayDate).toEqual('Today');
  });

  test('relative dates yesterdays date', () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const result = createTxDateFormatList([createFakeTx(dayjs().subtract(1, 'day').unix())]);
    expect(result[0].date).toEqual(yesterday.toISOString().split('T')[0]);
    expect(result[0].displayDate).toEqual('Yesterday');
  });

  test('dates from this year omit year', () => {
    const date = new Date();
    date.setFullYear(date.getFullYear());
    date.setMonth(6);
    const result = createTxDateFormatList([createFakeTx(dayjs(date).unix())]);
    expect(result[0].date).toEqual(date.toISOString().split('T')[0]);
    expect(result[0].displayDate).not.toContain(new Date().getFullYear().toString());
  });
});
