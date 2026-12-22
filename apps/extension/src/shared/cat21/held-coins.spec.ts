import { describe, it } from 'vitest';

describe('coins kept from the agent while an earlier transaction may have spent them', () => {
  it.todo('a call that chose its coin before it was spent sends nothing, though a read freed it');
  it.todo('a coin the outspend read says is spent counts as sent and is not asked for again');
  it.todo('a refusal and wallet_status say that coins are held back and when to try again');
  it.todo('the held sats are a number of their own');
});

describe('coins at other addresses are scanned within bounds', () => {
  it.todo('a few at a time, none after the wait is over, each coin once');
  it.todo('the dialog scans them only when the payment address does not cover the action');
});
