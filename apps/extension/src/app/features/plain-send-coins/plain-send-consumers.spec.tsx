import { describe, it } from 'vitest';

// Spec stubs: every plain-send consumer reads the one list `usePlainSendCoins`
// yields; none passes an asset, unknown or taproot coin to coin selection.

describe('plain-send consumers never select a kept-out coin', () => {
  it.todo('the send form validates and navigates with the spendable list');
  it.todo('send max computes over the spendable list');
  it.todo('the fee list prices its options over the spendable list');
  it.todo('the fee loader prices its options over the spendable list');
  it.todo('the custom fee prices over the spendable list');
  it.todo('the spend validation checks against the spendable total');
  it.todo('the dApp sendTransfer loader hands the spendable list on');
});

describe('the kept-out line', () => {
  it.todo('names each asset on a kept-out coin with the SDK words');
  it.todo('says "Content unknown" for a failed scan, with Retry');
  it.todo('holds the CTA with "Checking your coins…" while coins scan');
  it.todo('says the coins cannot be checked on a network without indexes, CTA live');
});

describe('the signPsbt dialog', () => {
  it.todo('names what each input the wallet signs carries');
  it.todo('says "Content unknown" for an input whose scan failed');
  it.todo('says an input cannot be checked on a network without indexes');
});
