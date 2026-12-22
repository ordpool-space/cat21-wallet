import { describe, it } from 'vitest';

/**
 * What a cat action does with coins at another address of the account than the
 * payment address (receive index 0/0): the case of a seed also used in another
 * wallet. The signer holds the payment address's key only.
 */
describe('a cat action with coins at other addresses of the account', () => {
  it.todo('mint, transfer and bid, popup and agent: only foreign coins, nothing signed or sent');
  it.todo('the change coin alone (1/0): nothing signed or sent');
  it.todo('a smaller foreign coin beside a covering payment coin: pays with the payment coin');
  it.todo('the refusal tells an agent the sats at the other addresses, with the sentence');
  it.todo('a bid the orderbook refuses with psbt-prevout-script-mismatch reads as not posted');
  it.todo('a foreign coin past the list: the signer refuses in both paths, nothing booked');
});
