import { describe, it } from 'vitest';

describe('an agent call after a broadcast', () => {
  it.todo('broadcast, worker restart, a lagging read lists the coin: the agent does not sign it');
  it.todo('a value from a read in flight at the broadcast does not hand out the spent coin');
  it.todo('wallet_status counts no spent coin');
  it.todo('the signer refuses a spent coin before the booking and the keys');
  it.todo('a manual signature and a fee bump of the same coin go through');
  it.todo('a clear refusal remembers nothing');
  it.todo('storage that cannot be read: the agent signs nothing and learns why');
});

describe('a denial of an attempt that stays booked', () => {
  it.todo(
    'says it counts towards the limit: node 400, API 503, unclear outcome, orderbook refusal'
  );
  it.todo("the signer's own refusals say nothing of the limit");
});

describe('a real accept with the signer check', () => {
  it.todo('popup and agent, the cat at the taproot address and at the payment address');
});
