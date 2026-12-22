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
  it('signs the shown transaction while the coins still give it', () => {
    const shown = built('aa', 141);
    expect(approvalStep(shown, built('aa', 141))).toEqual({
      step: 'sign',
      tx: { hex: 'aa', fee: 141 },
    });
  });

  it('shows another transaction first, also at the same fee', () => {
    const next = built('bb', 141);
    expect(approvalStep(built('aa', 141), next)).toEqual({ step: 'show', next });
  });

  it('signs nothing when the coins no longer cover the send, or cover it only now', () => {
    const notCovered: Built = { kind: 'not-covered' };
    expect(approvalStep(built('aa', 141), notCovered)).toEqual({ step: 'show', next: notCovered });
    const next = built('aa', 141);
    expect(approvalStep(notCovered, next)).toEqual({ step: 'show', next });
  });
});
