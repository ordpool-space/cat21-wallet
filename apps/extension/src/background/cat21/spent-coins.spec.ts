import { onBuiltIn } from '@tests/unit/sent-on';
import { spendersNotAsked } from '@tests/unit/spenders-not-asked';
import { describe, expect, it, vi } from 'vitest';

import {
  type NetworkConfiguration,
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { UNCONFIRMED_ASK_MS } from '@shared/cat21/spent-coin-refusals';
import type { SentOn, SpendAttempt } from '@shared/cat21/spent-outpoints';

import { createOneAtATime } from './one-at-a-time';
import type { CoinQuestion, CoinSpend, CoinSpender } from './outspend-read';
import { RELEASE_MS, SECOND_LOOK_MS, createSpentCoins } from './spent-coins';

const KEY = 'cat21:spent-coins';
const ACCOUNT = 'aabbccdd:0';
const COIN = `${'a1'.repeat(32)}:0`;
const OTHER = `${'a2'.repeat(32)}:1`;
const { sentOn: ON_MAINNET } = onBuiltIn(NetworkIds.mainnet);
const TX_A = 'b1'.repeat(32);
const TX_B = 'b2'.repeat(32);

/** One browser session: its storage outlives the workers started on it. */
function browserSession() {
  const items = new Map<string, unknown>();
  const fails = { get: false, set: false };
  const clock = { ms: 1_000_000 };
  let tries = 0;
  const readSpend = vi.fn((_sentOn: SentOn, _question: CoinQuestion) =>
    Promise.resolve<CoinSpend>('unspent')
  );
  const readSpenders = vi.fn((_bitcoinUrl: string, outpoints: readonly string[]) =>
    Promise.resolve(new Map<string, CoinSpender | null>(outpoints.map(one => [one, null])))
  );
  const networks = new Map<string, NetworkConfiguration>(Object.entries(defaultNetworksKeyedById));
  const area = {
    get: (key: string) =>
      fails.get
        ? Promise.reject(new Error('storage is gone'))
        : Promise.resolve(items.has(key) ? { [key]: structuredClone(items.get(key)) } : {}),
    set: (entries: Record<string, unknown>) => {
      if (fails.set) return Promise.reject(new Error('QUOTA_BYTES'));
      for (const [key, value] of Object.entries(entries)) items.set(key, structuredClone(value));
      return Promise.resolve();
    },
  };
  return {
    items,
    fails,
    clock,
    readSpend,
    readSpenders,
    networks,
    startWorker: () =>
      createSpentCoins({
        area,
        inTurn: createOneAtATime(),
        now: () => clock.ms,
        readSpend,
        readSpenders,
        networkOf: id => Promise.resolve(networks.get(id)),
      }),
    /** One try to send `txid`, which spends `outpoints`. */
    tryOf(txid: string, outpoints = [COIN], network = NetworkIds.mainnet): SpendAttempt {
      tries += 1;
      return { id: `try-${tries}`, txid, accountId: ACCOUNT, outpoints, ...onBuiltIn(network) };
    },
  };
}

type Worker = ReturnType<typeof createSpentCoins>;

async function heldBy(worker: Worker) {
  return Object.fromEntries((await worker.touchedAmong([COIN, OTHER])).held);
}
async function freedBy(worker: Worker) {
  return [...(await worker.touchedAmong([COIN, OTHER])).freed];
}

describe('a transaction is noted before it is sent', () => {
  it('its coins are held from then on, also by the next worker', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    expect(await heldBy(worker)).toEqual({});
    const attempt = tryOf(TX_A);
    expect(await worker.hold(attempt)).toBeNull();
    expect(await heldBy(startWorker())).toEqual({ [COIN]: 'unclear' });
    await startWorker().settle(attempt, 'sent');
    expect(await heldBy(startWorker())).toEqual({ [COIN]: 'sent' });
  });

  it('the note says which transaction of which account, where, when and what became of it', async () => {
    const { startWorker, tryOf, items, clock } = browserSession();
    const attempt = tryOf(TX_A, [COIN], NetworkIds.testnet4);
    await startWorker().hold(attempt);
    const note = {
      id: attempt.id,
      txid: TX_A,
      accountId: ACCOUNT,
      at: clock.ms,
      line: attempt.id,
    };
    const { network, sentOn } = onBuiltIn(NetworkIds.testnet4);
    const coin = { network, sentOn: [sentOn], answer: null, freedFrom: [] };
    expect(items.get(KEY)).toEqual({
      [COIN]: { ...coin, notes: [{ ...note, outcome: 'unclear' }] },
    });
    clock.ms += 1_000;
    await startWorker().settle(attempt, 'sent');
    expect(items.get(KEY)).toEqual({
      [COIN]: { ...coin, notes: [{ ...note, at: clock.ms, outcome: 'sent' }] },
    });
  });

  it('of two transactions over one coin in the same moment one gets through', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const answers = await Promise.all([worker.hold(tryOf(TX_A)), worker.hold(tryOf(TX_B))]);
    expect(answers).toEqual([null, 'unclear']);
  });

  it('with one of its two coins taken it leaves no note on either', async () => {
    const { startWorker, tryOf, items } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    const before = structuredClone(items.get(KEY));
    expect(await worker.hold(tryOf(TX_B, [OTHER, COIN]))).toBe('sent');
    expect(items.get(KEY)).toEqual(before);
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
  });

  it('the same transaction may be sent again, whatever became of it', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    expect(await worker.hold(tryOf(TX_A))).toBeNull();
    await worker.settle(first, 'sent');
    const again = tryOf(TX_A);
    expect(await worker.hold(again)).toBeNull();
    // The second answer says nothing about the first.
    await worker.settle(again, 'unclear');
    expect(await worker.hold(tryOf(TX_B))).toBe('sent');
  });

  it('a refusal takes its own note away, on every coin, and no other', async () => {
    const { startWorker, tryOf, items } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    const again = tryOf(TX_A, [COIN, OTHER]);
    await worker.hold(first);
    await worker.hold(again);
    await startWorker().settle(again, 'refused');
    expect(await heldBy(worker)).toEqual({ [COIN]: 'unclear' });
    await worker.settle(first, 'refused');
    expect(items.get(KEY)).toEqual({});
    expect(await worker.hold(tryOf(TX_B))).toBeNull();
  });
});

describe('a transaction that replaces another on purpose', () => {
  it('holds the coins once it is sent, and the network is asked about both', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    const bump = tryOf(TX_B);
    expect(await worker.hold(bump, { replacedTxid: TX_A })).toBeNull();
    await worker.settle(bump, 'sent', { replacedTxid: TX_A });
    clock.ms += RELEASE_MS;
    await heldBy(worker);
    expect(readSpend.mock.calls).toEqual([[ON_MAINNET, { outpoint: COIN, spentBy: [TX_A, TX_B] }]]);
    expect(await worker.hold(tryOf(TX_A))).toBe('sent');
  });

  it.each(['refused', 'unclear'] as const)(
    'leaves the first one its note when its own answer is %s',
    async outcome => {
      const { startWorker, tryOf } = browserSession();
      const worker = startWorker();
      const first = tryOf(TX_A);
      await worker.hold(first);
      await worker.settle(first, 'sent');
      const bump = tryOf(TX_B);
      await worker.hold(bump, { replacedTxid: TX_A });
      await worker.settle(bump, outcome, { replacedTxid: TX_A });
      expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
      expect(await worker.hold(tryOf(TX_A))).toBeNull();
    }
  );
});

describe('a transaction that names the one it replaces', () => {
  const TX_C = 'b3'.repeat(32);

  it.each(['sent', 'unclear'] as const)(
    'spends no coin of a third one, which is %s',
    async outcome => {
      const { startWorker, tryOf, items } = browserSession();
      const worker = startWorker();
      const third = tryOf(TX_B, [OTHER]);
      await worker.hold(tryOf(TX_A));
      await worker.hold(third);
      await worker.settle(third, outcome);
      const before = structuredClone(items.get(KEY));
      const bump = tryOf(TX_C, [COIN, OTHER]);
      expect(await worker.hold(bump, { replacedTxid: TX_A })).toBe(outcome);
      expect(items.get(KEY)).toEqual(before);
    }
  );

  it('is refused when it shares no coin with an earlier replacement that may be out', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A, [COIN, OTHER]);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    const second = tryOf(TX_B, [COIN]);
    await worker.hold(second, { replacedTxid: TX_A });
    await worker.settle(second, 'unclear', { replacedTxid: TX_A });
    const beside = tryOf(TX_C, [OTHER]);
    expect(await worker.hold(beside, { replacedTxid: TX_A })).toBe('unclear');
    const instead = tryOf(TX_C, [COIN, OTHER]);
    expect(await worker.hold(instead, { replacedTxid: TX_A })).toBeNull();
  });

  it('is refused when it shares no coin with the one it names', async () => {
    const { startWorker, tryOf, items } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    const before = structuredClone(items.get(KEY));
    expect(await worker.hold(tryOf(TX_B, [OTHER]), { replacedTxid: TX_A })).toBe('unclear');
    expect(items.get(KEY)).toEqual(before);
  });

  it('lifts nothing with a name nobody noted', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    expect(await worker.hold(tryOf(TX_C), { replacedTxid: TX_B })).toBe('sent');
  });

  it.each([
    ['the first one', TX_A],
    ['the earlier replacement', TX_B],
  ])('may come after a replacement nobody knows of, in place of %s', async (_label, txid) => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    await worker.hold(tryOf(TX_B), { replacedTxid: TX_A });
    expect(await worker.hold(tryOf(TX_C), { replacedTxid: txid })).toBeNull();
  });
});

describe('transactions that replace one another', () => {
  const THIRD = `${'a3'.repeat(32)}:0`;
  const [TX_C, TX_D, TX_E] = ['b3', 'b4', 'b5'].map(byte => byte.repeat(32));

  function line() {
    const session = browserSession();
    const worker = session.startWorker();
    /** Notes `txid` in place of `replacedTxid`, and keeps `outcome` when there is one. */
    async function add(
      txid: string,
      outpoints: string[],
      replacedTxid: string | null = null,
      outcome: 'sent' | 'unclear' | 'refused' | null = 'sent'
    ) {
      const attempt = session.tryOf(txid, outpoints);
      const held = await worker.hold(attempt, { replacedTxid });
      if (held === null && outcome) await worker.settle(attempt, outcome, { replacedTxid });
      return held;
    }
    return { ...session, worker, add };
  }

  it('share a coin with the first one too, which can still go through', async () => {
    const { add } = line();
    expect(await add(TX_A, [COIN])).toBeNull();
    expect(await add(TX_B, [COIN, THIRD], TX_A)).toBeNull();
    // It shares one with B, but none with A.
    expect(await add(TX_C, [THIRD], TX_B)).toBe('sent');
    expect(await add(TX_C, [COIN], TX_B)).toBeNull();
  });

  it('may each leave out a coin of the first one', async () => {
    const { add } = line();
    await add(TX_A, [COIN, OTHER]);
    await add(TX_B, [COIN], TX_A);
    expect(await add(TX_C, [COIN], TX_B)).toBeNull();
  });

  it('stay one line when one in the middle is refused', async () => {
    const { add, worker, tryOf } = line();
    await add(TX_A, [COIN, OTHER]);
    const second = tryOf(TX_B, [COIN]);
    await worker.hold(second, { replacedTxid: TX_A });
    await add(TX_C, [COIN], TX_B, 'unclear');
    await worker.settle(second, 'refused', { replacedTxid: TX_A });
    // It shares a coin with A, but none with C.
    expect(await add(TX_D, [OTHER], TX_A)).toBe('unclear');
    expect(await add(TX_D, [COIN, OTHER], TX_A)).toBeNull();
  });

  it.each([
    ['the first', TX_A],
    ['the last', TX_D],
  ])('are all looked at, also from the one named at %s', async (_label, named) => {
    const { add } = line();
    await add(TX_A, [COIN, OTHER]);
    await add(TX_B, [COIN, OTHER, THIRD], TX_A);
    await add(TX_C, [COIN, OTHER, THIRD], TX_B);
    await add(TX_D, [COIN, THIRD], TX_C);
    // Every one of the four has another coin in common with it, but one of them none.
    const beside = named === TX_A ? OTHER : THIRD;
    expect(await add(TX_E, [beside], named)).toBe('sent');
    expect(await add(TX_E, [COIN], named)).toBeNull();
  });

  it('a refused one holds no coin, and is forgotten with the last of its line', async () => {
    const { add, worker, tryOf, items } = line();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await add(TX_B, [COIN, OTHER], TX_A, 'refused');
    expect(await heldBy(worker)).toEqual({ [COIN]: 'unclear' });
    expect(await freedBy(worker)).toEqual([]);
    expect(await add(TX_C, [OTHER], null, null)).toBeNull();
    await worker.settle(first, 'refused');
    expect(items.get(KEY)).toEqual({
      [OTHER]: expect.objectContaining({ notes: [expect.objectContaining({ txid: TX_C })] }),
    });
  });

  it('a coin freed by time still counts for the line, and holds nothing', async () => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN]);
    await add(TX_B, [COIN, THIRD], TX_A);
    clock.ms += RELEASE_MS;
    await worker.touchedAmong([COIN]);
    clock.ms += SECOND_LOOK_MS;
    expect(await heldBy(worker)).toEqual({});
    expect(await freedBy(worker)).toEqual([COIN]);
    expect(readSpend.mock.calls.map(([, { outpoint }]) => outpoint)).toEqual([COIN, COIN]);
    // The network named neither, but A may be known elsewhere, and this one shares none with it.
    expect(await add(TX_C, [THIRD], TX_B)).toBe('unclear');
    expect(await add(TX_C, [COIN, THIRD], TX_B)).toBeNull();
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
  });

  it('one that was refused joins again like a new one, with or without a name', async () => {
    const { add, worker, clock } = line();
    await add(TX_A, [COIN, OTHER]);
    await add(TX_B, [COIN, THIRD], TX_A, 'refused');
    await add(TX_C, [OTHER], TX_A);
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      clock.ms += wait;
      await worker.touchedAmong([COIN]);
    }
    expect(await freedBy(worker)).toEqual([COIN]);
    // It shares no coin with C.
    expect(await add(TX_B, [COIN, THIRD])).toBe('sent');
    expect(await add(TX_B, [COIN, THIRD], TX_A)).toBe('sent');
  });

  it('one that was refused is not sent again once the first one was refused too', async () => {
    const { add, worker, tryOf } = line();
    const first = tryOf(TX_A, [COIN, OTHER]);
    await worker.hold(first);
    await add(TX_B, [COIN, THIRD], TX_A, 'refused');
    await add(TX_C, [OTHER], TX_A);
    await worker.settle(first, 'refused');
    expect(await heldBy(worker)).toEqual({ [OTHER]: 'sent' });
    expect(await add(TX_B, [COIN, THIRD])).toBe('sent');
  });

  it('one whose own note still stands goes through again without a name', async () => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN, OTHER]);
    await add(TX_B, [COIN, THIRD], TX_A, 'unclear');
    expect(await add(TX_A, [COIN, OTHER])).toBeNull();
    expect(await add(TX_B, [COIN, THIRD], null, 'unclear')).toBeNull();
    // Also once a block holds it, which nobody new can join.
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValue('confirmed');
    await worker.touchedAmong([COIN]);
    expect(await add(TX_A, [COIN, OTHER])).toBeNull();
    expect(await add(TX_C, [COIN, OTHER], TX_A)).toBe('replaced-confirmed');
  });

  it('one of two at once stays in the line when its answer comes last', async () => {
    const { add, worker, tryOf } = line();
    await add(TX_A, [COIN, OTHER]);
    const [second, third] = [tryOf(TX_B, [COIN, THIRD]), tryOf(TX_C, [COIN, OTHER])];
    const inPlaceOfA = { replacedTxid: TX_A };
    expect(await worker.hold(second, inPlaceOfA)).toBeNull();
    expect(await worker.hold(third, inPlaceOfA)).toBeNull();
    await worker.settle(third, 'sent', inPlaceOfA);
    await worker.settle(second, 'unclear', inPlaceOfA);
    // It shares a coin with A and C, but none with B.
    expect(await add(TX_D, [OTHER], TX_C)).toBe('sent');
  });

  it('a coin freed by time stays free when another one joins without it', async () => {
    const { add, worker, clock } = line();
    await add(TX_A, [COIN, OTHER]);
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      clock.ms += wait;
      await worker.touchedAmong([OTHER]);
    }
    expect(await add(TX_B, [COIN], TX_A)).toBeNull();
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
    expect(await freedBy(worker)).toEqual([OTHER]);
  });

  it('ends with its last coin', async () => {
    const { add, worker, clock, items } = line();
    await add(TX_A, [COIN]);
    await add(TX_B, [COIN, OTHER], TX_A);
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      clock.ms += wait;
      await worker.touchedAmong([COIN]);
    }
    for (const _look of [1, 2]) {
      await worker.touchedAmong([OTHER]);
      clock.ms += SECOND_LOOK_MS;
    }
    const free = { network: 'mainnet', sentOn: [ON_MAINNET], notes: [], answer: null };
    expect(items.get(KEY)).toEqual({
      [COIN]: { ...free, freedFrom: [TX_A, TX_B] },
      [OTHER]: { ...free, freedFrom: [TX_B] },
    });
    expect(await add(TX_C, [OTHER])).toBeNull();
  });

  it('is not over when a block holds a coin only a refused one had', async () => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN]);
    await add(TX_B, [COIN, OTHER], TX_A, 'refused');
    await add(TX_C, [OTHER]);
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValue('confirmed');
    await worker.touchedAmong([OTHER]);
    expect(await add(TX_D, [COIN], TX_A)).toBeNull();
  });

  it('a replaced one is not sent again, also when its own answer comes late', async () => {
    const { add, worker, tryOf } = line();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await add(TX_B, [COIN], TX_A);
    await worker.settle(first, 'sent');
    expect(await add(TX_A, [COIN])).toBe('sent');
    expect(await add(TX_A, [COIN], TX_A)).toBe('sent');
    expect(await add(TX_B, [COIN])).toBeNull();
  });

  it('a replaced one holds nothing any more once its late answer is a refusal', async () => {
    const { add, worker, tryOf } = line();
    const first = tryOf(TX_A, [COIN, OTHER]);
    await worker.hold(first);
    await add(TX_B, [COIN, THIRD], TX_A);
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent', [OTHER]: 'sent' });
    await worker.settle(first, 'refused');
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
    // The next one need not share a coin with it.
    expect(await add(TX_C, [THIRD], TX_B)).toBeNull();
  });

  it('a replaced one asked for again without a name hears that the other one is in a block', async () => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN]);
    await add(TX_B, [COIN], TX_A);
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValue('confirmed');
    await worker.touchedAmong([COIN]);
    expect(await add(TX_A, [COIN])).toBe('replaced-confirmed');
  });

  it('a name nobody noted says nothing, also later', async () => {
    const { add } = line();
    expect(await add(TX_D, [THIRD], TX_A)).toBeNull();
    await add(TX_A, [COIN]);
    expect(await add(TX_C, [COIN, THIRD], TX_A)).toBe('sent');
  });

  it('two lines are one once a transaction is in both', async () => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN, OTHER]);
    clock.ms += RELEASE_MS;
    readSpend.mockImplementation((_network, { outpoint }) =>
      Promise.resolve(outpoint === COIN ? 'unspent' : 'unconfirmed')
    );
    await heldBy(worker);
    clock.ms += SECOND_LOOK_MS;
    expect(await heldBy(worker)).toEqual({ [OTHER]: 'sent' });
    await add(TX_B, [COIN, THIRD]);
    expect(await add(TX_A, [COIN, OTHER], TX_B)).toBeNull();
    expect(await add(TX_C, [OTHER], TX_A)).toBe('sent');
    expect(await add(TX_C, [COIN, OTHER], TX_A)).toBeNull();
  });

  it.each([
    ['confirmed', 'replaced-confirmed'],
    ['unconfirmed', null],
  ] as const)('the next one, while the network says "%s" of a coin', async (spend, answer) => {
    const { add, worker, clock, readSpend } = line();
    await add(TX_A, [COIN, OTHER]);
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValue(spend);
    await worker.touchedAmong([COIN]);
    expect(await add(TX_B, [COIN], TX_A)).toBe(answer);
    expect(await add(TX_C, [OTHER], TX_A)).toBe(spend === 'confirmed' ? answer : 'sent');
  });

  it('one of another network is replaced by none, also over the same coin', async () => {
    const { add, worker, tryOf } = line();
    await add(TX_A, [COIN]);
    const elsewhere = tryOf(TX_B, [COIN], NetworkIds.testnet4);
    expect(await worker.hold(elsewhere, { replacedTxid: TX_A })).toBe('sent');
  });
});

describe('the network frees a coin', () => {
  it.each(['sent', 'unclear', null] as const)(
    '10 minutes after its last note, on the second "unspent" a minute later (answer: %s)',
    async outcome => {
      const { startWorker, tryOf, clock, readSpend } = browserSession();
      const attempt = tryOf(TX_A);
      const first = startWorker();
      await first.hold(attempt);
      // Without an answer the worker ended between the note and the request.
      if (outcome) await first.settle(attempt, outcome);
      const held = { [COIN]: outcome ?? 'unclear' };
      const heldAfterOne = { [COIN]: outcome === 'sent' ? 'sent' : 'soon-free' };

      expect([RELEASE_MS, SECOND_LOOK_MS]).toEqual([600_000, 60_000]);
      clock.ms += RELEASE_MS - 1;
      expect(await heldBy(startWorker())).toEqual(held);
      expect(readSpend).not.toHaveBeenCalled();
      clock.ms += 1;
      expect(await heldBy(startWorker())).toEqual(heldAfterOne);
      expect(readSpend).toHaveBeenCalledTimes(1);
      clock.ms += SECOND_LOOK_MS - 1;
      expect(await heldBy(startWorker())).toEqual(heldAfterOne);
      expect(readSpend).toHaveBeenCalledTimes(1);
      clock.ms += 1;
      expect(await heldBy(startWorker())).toEqual({});
      expect(readSpend).toHaveBeenCalledTimes(2);

      // It is known as freed from then on, and another transaction may have it.
      expect(await freedBy(startWorker())).toEqual([COIN]);
      const next = tryOf(TX_B);
      expect(await startWorker().hold(next)).toBeNull();
      expect(await freedBy(startWorker())).toEqual([]);
      await startWorker().settle(next, 'refused');
      expect(await freedBy(startWorker())).toEqual([COIN]);
      expect(readSpend).toHaveBeenCalledTimes(2);
    }
  );

  it('not when it knows the transaction again a minute after the first "unspent"', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    clock.ms += RELEASE_MS;
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
    clock.ms += SECOND_LOOK_MS;
    readSpend.mockResolvedValueOnce('unconfirmed');
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
    // The next look is an hour later, and one "unspent" is not enough then either.
    expect(UNCONFIRMED_ASK_MS).toBe(3_600_000);
    clock.ms += UNCONFIRMED_ASK_MS - 1;
    await heldBy(worker);
    expect(readSpend).toHaveBeenCalledTimes(2);
    clock.ms += 1;
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
    clock.ms += SECOND_LOOK_MS;
    expect(await heldBy(worker)).toEqual({});
  });

  it('not by two answers of the same moment', async () => {
    const { startWorker, tryOf, clock } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    clock.ms += RELEASE_MS;
    await Promise.all([heldBy(worker), heldBy(worker), heldBy(worker)]);
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
  });

  it('not when a question fails', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    clock.ms += RELEASE_MS;
    readSpend.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
    expect(await heldBy(worker)).toEqual({ [COIN]: 'unclear' });
    clock.ms += SECOND_LOOK_MS;
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
    clock.ms += SECOND_LOOK_MS;
    readSpend.mockRejectedValueOnce(new Error('outspends: HTTP 503'));
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
    expect(await heldBy(worker)).toEqual({});
  });

  it('not with an answer from before the last note', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    clock.ms += RELEASE_MS;
    await heldBy(worker);
    clock.ms += SECOND_LOOK_MS;
    readSpend.mockImplementationOnce(async () => {
      await worker.hold(tryOf(TX_A));
      return 'unspent';
    });
    expect(await heldBy(worker)).toEqual({ [COIN]: 'unclear' });
    clock.ms += RELEASE_MS - 1;
    await heldBy(worker);
    expect(readSpend).toHaveBeenCalledTimes(2);
    clock.ms += 1;
    // Both answers count from the last note on.
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
  });

  it('never once a block holds the transaction that spends it', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    const attempt = tryOf(TX_A);
    await worker.hold(attempt);
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValueOnce('confirmed');
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
    await worker.settle(attempt, 'refused');
    clock.ms += UNCONFIRMED_ASK_MS * 24;
    expect(await heldBy(worker)).toEqual({ [COIN]: 'sent' });
    expect(readSpend).toHaveBeenCalledTimes(1);
    expect(await worker.hold(tryOf(TX_B))).toBe('sent');
  });

  it('on two answers also when its last note was refused meanwhile', async () => {
    const { startWorker, tryOf, clock, readSpend } = browserSession();
    const worker = startWorker();
    const attempt = tryOf(TX_A);
    await worker.hold(attempt);
    clock.ms += RELEASE_MS;
    readSpend.mockResolvedValueOnce('unconfirmed');
    await heldBy(worker);
    await worker.settle(attempt, 'refused');
    clock.ms += UNCONFIRMED_ASK_MS;
    expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free' });
    clock.ms += SECOND_LOOK_MS;
    expect(await heldBy(worker)).toEqual({});
  });
});

it('each coin is asked of its own network, with every transaction noted on it', async () => {
  const { startWorker, tryOf, clock, readSpend } = browserSession();
  const worker = startWorker();
  await worker.hold(tryOf(TX_A, [COIN], NetworkIds.testnet4));
  await worker.hold(tryOf(TX_B, [COIN], NetworkIds.testnet4), { replacedTxid: TX_A });
  await worker.hold(tryOf(TX_B, [OTHER], NetworkIds.mainnet));
  clock.ms += RELEASE_MS;
  expect(await heldBy(worker)).toEqual({ [COIN]: 'soon-free', [OTHER]: 'soon-free' });
  expect(readSpend.mock.calls).toEqual([
    [onBuiltIn(NetworkIds.testnet4).sentOn, { outpoint: COIN, spentBy: [TX_A, TX_B] }],
    [ON_MAINNET, { outpoint: OTHER, spentBy: [TX_B] }],
  ]);
});

it('a coin is asked for on the chain of its last note only', async () => {
  const { startWorker, tryOf, clock, readSpend } = browserSession();
  const worker = startWorker();
  await worker.hold(tryOf(TX_A, [COIN], NetworkIds.testnet4));
  await worker.hold(tryOf(TX_A, [COIN], NetworkIds.mainnet));
  clock.ms += RELEASE_MS;
  await heldBy(worker);
  expect(readSpend.mock.calls.map(([sentOn]) => sentOn)).toEqual([ON_MAINNET]);
});

describe('storage that does not work', () => {
  it('refuses when a note is not stored, and notes nothing later', async () => {
    const { startWorker, tryOf, fails } = browserSession();
    const worker = startWorker();
    fails.set = true;
    await expect(worker.hold(tryOf(TX_A))).rejects.toThrow('spent-coins-unreadable');
    fails.set = false;
    expect(await heldBy(worker)).toEqual({});
  });

  it('leaves the note from before the request when the answer is not stored', async () => {
    const { startWorker, tryOf, fails } = browserSession();
    const worker = startWorker();
    const attempt = tryOf(TX_A);
    await worker.hold(attempt);
    fails.set = true;
    await worker.settle(attempt, 'refused');
    fails.set = false;
    expect(await heldBy(startWorker())).toEqual({ [COIN]: 'unclear' });
  });

  const note = { id: 'a', txid: TX_A, accountId: ACCOUNT, at: 1, outcome: 'sent', line: 'a' };
  const coin = {
    network: 'mainnet',
    sentOn: [ON_MAINNET],
    notes: [note],
    answer: null,
    freedFrom: [],
  };
  it.each([
    ['no record', []],
    ['another outpoint', { nowhere: coin }],
    ['another network', { [COIN]: { ...coin, network: 'elsewhere' } }],
    ['no place it was sent to', { [COIN]: { ...coin, sentOn: [] } }],
    ['a place without a server', { [COIN]: { ...coin, sentOn: [{ networkId: 'mainnet' }] } }],
    ['another note', { [COIN]: { ...coin, notes: [{ ...note, txid: 'b1' }] } }],
    ['a note of no account', { [COIN]: { ...coin, notes: [{ ...note, accountId: undefined }] } }],
    ['another outcome', { [COIN]: { ...coin, notes: [{ ...note, outcome: 'gone' }] } }],
    ['a note of no line', { [COIN]: { ...coin, notes: [{ ...note, line: undefined }] } }],
    ['another answer', { [COIN]: { ...coin, answer: { spend: 'spent', since: 1, at: 1 } } }],
    ['a coin freed from nothing', { [COIN]: { ...coin, freedFrom: undefined } }],
    ['a coin freed from what is no id', { [COIN]: { ...coin, freedFrom: ['b1'] } }],
    ['nothing known of a coin', { [COIN]: { ...coin, notes: [] } }],
  ])('is never read as empty: %s', async (_label, stored) => {
    const { startWorker, tryOf, items } = browserSession();
    items.set(KEY, stored);
    await expect(startWorker().touchedAmong([])).rejects.toThrow('spent-coins-unreadable');
    await expect(startWorker().hold(tryOf(TX_A))).rejects.toThrow('spent-coins-unreadable');
    expect(items.get(KEY)).toEqual(stored);
  });

  it('refuses when it cannot be read', async () => {
    const { startWorker, tryOf, fails } = browserSession();
    fails.get = true;
    await expect(startWorker().touchedAmong([COIN])).rejects.toThrow('spent-coins-unreadable');
    await expect(startWorker().hold(tryOf(TX_A))).rejects.toThrow('spent-coins-unreadable');
  });
});

describe('what else goes with the notes', () => {
  it('is written in the one call that writes them', async () => {
    const set = vi.fn((_items: Record<string, unknown>) => Promise.resolve());
    const worker = createSpentCoins({
      area: { get: () => Promise.resolve({}), set },
      inTurn: createOneAtATime(),
      now: () => 1,
      readSpend: () => Promise.resolve<CoinSpend>('unspent'),
      ...spendersNotAsked,
    });
    const { tryOf } = browserSession();
    await worker.hold(tryOf(TX_A), {
      alsoStore: () => Promise.resolve({ entries: { 'a-request': 'sending' } }),
    });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toMatchObject({
      'a-request': 'sending',
      [KEY]: { [COIN]: expect.anything() },
    });
  });

  it('stays out with them when a condition refuses, which is asked under the lock', async () => {
    const { startWorker, tryOf, items } = browserSession();
    const worker = startWorker();
    const asked = Promise.withResolvers<void>();
    const refused = worker.hold(tryOf(TX_A), {
      assertMayHold: () => asked.promise,
      alsoStore: () => Promise.resolve({ entries: { 'a-request': 'sending' } }),
    });
    let isNextDone = false;
    const next = worker.hold(tryOf(TX_B, [OTHER])).then(() => (isNextDone = true));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(isNextDone).toBe(false);
    asked.reject(new Error('no longer open'));
    await expect(refused).rejects.toThrow('no longer open');
    await next;
    expect([...items.keys()]).toEqual([KEY]);
    expect(await heldBy(worker)).toEqual({ [OTHER]: 'unclear' });
  });
});

describe('a transaction a site gets signed', () => {
  async function standingOf(worker: Worker, outpoints: string[], txid: string | null) {
    return (await worker.standingOf({ outpoints, txid, networkId: 'mainnet' })).standing;
  }

  it('may share a coin whose other transaction is not known to be out, and no other', async () => {
    const { startWorker, tryOf } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    expect(await worker.hold(tryOf(TX_B), { mayShareUnclear: true })).toBeNull();
    await worker.settle(first, 'sent');
    const third = tryOf('b3'.repeat(32));
    expect(await worker.hold(third, { mayShareUnclear: true })).toBe('sent');
  });

  it('finds a coin free without a note, or with one of the same transaction', async () => {
    const { startWorker, tryOf, readSpend } = browserSession();
    const worker = startWorker();
    expect(await standingOf(worker, [COIN], TX_A)).toBe('free');
    await worker.hold(tryOf(TX_A));
    expect(await standingOf(worker, [COIN], TX_A)).toBe('free');
    expect(readSpend).not.toHaveBeenCalled();
  });

  it.each<[CoinSpend, string]>([
    ['unspent', 'signed-before'],
    ['unconfirmed', 'spent'],
    ['confirmed', 'spent-in-block'],
  ])('asks the network about a coin signed for before: %s', async (spend, standing) => {
    const { startWorker, tryOf, readSpend, items } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    const before = structuredClone(items.get(KEY));
    readSpend.mockResolvedValueOnce(spend);
    expect(await standingOf(worker, [OTHER, COIN], TX_B)).toBe(standing);
    expect(readSpend.mock.calls).toEqual([[ON_MAINNET, { outpoint: COIN, spentBy: [TX_A] }]]);
    // An answer from before the ten minutes frees nothing later.
    expect(items.get(KEY)).toEqual(before);
  });

  /** A coin noted for A, which the network freed. */
  async function freedCoin() {
    const session = browserSession();
    const worker = session.startWorker();
    await worker.hold(session.tryOf(TX_A));
    for (const wait of [RELEASE_MS, SECOND_LOOK_MS]) {
      session.clock.ms += wait;
      await worker.touchedAmong([COIN]);
    }
    session.readSpend.mockClear();
    return { ...session, worker };
  }

  it.each<[CoinSpend, string]>([
    ['unspent', 'freed'],
    ['unconfirmed', 'spent'],
    ['confirmed', 'spent-in-block'],
  ])('finds a freed coin signed for before, which can still be spent: %s', async (spend, found) => {
    const { worker, readSpend } = await freedCoin();
    readSpend.mockResolvedValueOnce(spend);
    expect(await standingOf(worker, [OTHER, COIN], TX_B)).toBe(found);
    expect(readSpend.mock.calls).toEqual([[ON_MAINNET, { outpoint: COIN, spentBy: [TX_A] }]]);
  });

  it('finds a freed coin free for the transaction it was held for', async () => {
    const { worker, readSpend } = await freedCoin();
    expect(await standingOf(worker, [COIN], TX_A)).toBe('free');
    expect(readSpend).not.toHaveBeenCalled();
  });

  it('finds a coin of a sent transaction spent, also when the network does not say', async () => {
    const { startWorker, tryOf, readSpend, readSpenders } = browserSession();
    const worker = startWorker();
    const first = tryOf(TX_A);
    await worker.hold(first);
    await worker.settle(first, 'sent');
    expect(await standingOf(worker, [COIN], null)).toBe('spent');
    expect(readSpend).not.toHaveBeenCalled();
    readSpenders.mockResolvedValue(new Map([[COIN, { txid: TX_A, isConfirmed: true }]]));
    expect(await standingOf(worker, [COIN], null)).toBe('spent-in-block');
    readSpenders.mockResolvedValue(new Map());
    expect(
      await worker.standingOf({ outpoints: [COIN], txid: null, networkId: 'mainnet' })
    ).toEqual({
      standing: 'spent',
      unchecked: [],
    });
  });

  it('gets no answer while the network or the storage gives none', async () => {
    const { startWorker, tryOf, readSpend, fails } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    readSpend.mockRejectedValueOnce(new Error('HTTP 503'));
    await expect(standingOf(worker, [COIN], TX_B)).rejects.toThrow('HTTP 503');
    fails.get = true;
    await expect(standingOf(worker, [COIN], TX_B)).rejects.toThrow('spent-coins-unreadable');
  });
});

describe('the coins of a request, and who spends them on its network', () => {
  const elsewhere = { txid: TX_B, isConfirmed: false };
  function ask(worker: Worker, outpoints = [COIN], networkId = 'mainnet') {
    return worker.standingOf({ outpoints, txid: TX_A, networkId });
  }
  const mainnetApi = defaultNetworksKeyedById[NetworkIds.mainnet].chain.bitcoin.bitcoinUrl;

  it.each([
    ['nobody', null, 'free'],
    ['the same transaction', { txid: TX_A, isConfirmed: false }, 'free'],
    ['the same transaction in a block', { txid: TX_A, isConfirmed: true }, 'free'],
    ['another one', elsewhere, 'spent'],
    ['another one in a block', { ...elsewhere, isConfirmed: true }, 'spent-in-block'],
  ])('a coin without a note, spent by %s', async (_label, spender, standing) => {
    const { startWorker, readSpenders } = browserSession();
    readSpenders.mockResolvedValue(new Map([[COIN, spender]]));
    expect(await ask(startWorker())).toEqual({ standing, unchecked: [] });
    expect(readSpenders.mock.calls).toEqual([[mainnetApi, [COIN]]]);
  });

  it('names each coin nobody answered for, and says the worst of the others', async () => {
    const { startWorker, readSpenders } = browserSession();
    readSpenders.mockResolvedValue(new Map([[OTHER, elsewhere]]));
    expect(await ask(startWorker(), [COIN, OTHER])).toEqual({
      standing: 'spent',
      unchecked: [COIN],
    });
  });

  it('names every coin when the question fails', async () => {
    const { startWorker, readSpenders } = browserSession();
    readSpenders.mockRejectedValue(new Error('HTTP 503'));
    expect(await ask(startWorker(), [COIN, OTHER])).toEqual({
      standing: 'free',
      unchecked: [COIN, OTHER],
    });
  });

  it('asks the server of a network the person added, and none for one that is gone', async () => {
    const { startWorker, readSpenders, networks } = browserSession();
    const { chain, ...signet } = defaultNetworksKeyedById[NetworkIds.signet];
    const bitcoin = { ...chain.bitcoin, bitcoinUrl: 'https://own.example/api' };
    networks.set('added', { ...signet, id: 'added', chain: { ...chain, bitcoin } });
    const worker = startWorker();
    expect(await ask(worker, [COIN], 'added')).toEqual({ standing: 'free', unchecked: [] });
    expect(readSpenders.mock.calls).toEqual([['https://own.example/api', [COIN]]]);
    expect(await ask(worker, [COIN], 'gone')).toEqual({ standing: 'free', unchecked: [COIN] });
    expect(readSpenders).toHaveBeenCalledTimes(1);
  });

  it('asks also about a coin noted for this very transaction', async () => {
    const { startWorker, tryOf, readSpenders } = browserSession();
    const worker = startWorker();
    await worker.hold(tryOf(TX_A));
    readSpenders.mockResolvedValue(new Map([[COIN, elsewhere]]));
    expect(await ask(worker)).toEqual({ standing: 'spent', unchecked: [] });
  });
});
