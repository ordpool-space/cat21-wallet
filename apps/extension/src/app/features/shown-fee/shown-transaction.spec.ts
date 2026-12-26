import { describe, expect, it } from 'vitest';

import { BitcoinError } from '@leather.io/bitcoin';

import { approvalStep, buildTransaction } from './shown-transaction';

interface Tx {
  hex: string;
  fee: number;
}
type Built = ReturnType<typeof buildTransaction<Tx>>;

function built(hex: string, fee: number): Built {
  return { kind: 'built', tx: { hex, fee } };
}

describe('buildTransaction', () => {
  it('keeps the built transaction', () => {
    expect(buildTransaction(() => ({ hex: 'aa', fee: 1 }))).toEqual(built('aa', 1));
  });

  it('answers "not covered" for coins that fall short and for no coins', () => {
    const fallShort = buildTransaction<Tx>(() => {
      throw new BitcoinError('InsufficientFunds');
    });
    expect(fallShort).toEqual({ kind: 'not-covered' });
    expect(buildTransaction<Tx>(() => undefined)).toEqual({ kind: 'not-covered' });
  });

  it('keeps every other failure', () => {
    const error = new BitcoinError('NoInputsToSign');
    const failed = buildTransaction<Tx>(() => {
      throw error;
    });
    expect(failed).toEqual({ kind: 'failed', error });
  });
});

describe('approvalStep', () => {
  /** An approval of `shown`, built at 2 sat/vB, with what the coins give now at each rate. */
  function approve(shown: Built, now: Record<number, Built>, rate = 2, isValid = false) {
    return approvalStep({ shown, shownRate: 2, rate, isValid, buildAt: atRate => now[atRate] });
  }

  it('signs the shown transaction while the coins still give it', () => {
    expect(approve(built('aa', 141), { 2: built('aa', 141) })).toEqual({
      step: 'sign',
      tx: { hex: 'aa', fee: 141 },
    });
  });

  it('shows another transaction first, also at the same fee', () => {
    const next = built('bb', 141);
    expect(approve(built('aa', 141), { 2: next })).toEqual({ step: 'show', next, change: 'coins' });
  });

  it('signs nothing when the coins no longer cover the send, or cover it only now', () => {
    const notCovered: Built = { kind: 'not-covered' };
    expect(approve(built('aa', 141), { 2: notCovered })).toMatchObject({
      step: 'show',
      next: notCovered,
    });
    const next = built('aa', 141);
    expect(approve(notCovered, { 2: next })).toMatchObject({ step: 'show', next });
  });

  it('shows the transaction of another rate, and says what changed', () => {
    const next = built('cc', 211);
    expect(approve(built('aa', 141), { 2: built('aa', 141), 3: next }, 3)).toEqual({
      step: 'show',
      next,
      change: 'rates',
    });
    expect(approve(built('aa', 141), { 2: built('bb', 141), 3: next }, 3)).toEqual({
      step: 'show',
      next,
      change: 'both',
    });
  });

  it('signs when another rate gives the same transaction', () => {
    const same = built('aa', 141);
    expect(approve(same, { 2: same, 2.001: same }, 2.001)).toMatchObject({ step: 'sign' });
  });

  it('signs a fee that is valid at every present rate, over the same coins', () => {
    const same = built('aa', 141);
    const now = { 2: same, 3: built('cc', 211) };
    expect(approve(same, now, 3, true)).toMatchObject({ step: 'sign' });
  });

  it('shows a send over other coins at the present rate, also while the fee is valid', () => {
    const next = built('cc', 211);
    const now = { 2: built('bb', 141), 3: next };
    expect(approve(built('aa', 141), now, 3, true)).toEqual({ step: 'show', next, change: 'both' });
  });
});
