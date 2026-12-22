import { describe, it } from 'vitest';

describe('checkBump: a fee bump needs clean inputs of its own and its change last', () => {
  it.todo('allows clean inputs, each with the script, value and key of its own coin');
  it.todo('refuses when the change is missing, ambiguous, not last, or the cat a mint makes');
  it.todo('refuses an input that is not a coin of the account with the script it spends');
  it.todo('refuses an input that carries a cat, an inscription, a rune or a rare sat');
  it.todo('refuses when the coins cannot be read or an input cannot be scanned');
  it.todo('refuses on a network without content indexes');
  it.todo('allows inputs that only the pending transaction itself spends');
});

describe('useBtcIncreaseFee', () => {
  it.todo('checks the inputs again right before signing, and signs nothing on a refusal');
});
