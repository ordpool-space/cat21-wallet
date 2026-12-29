import { describe, it } from 'vitest';

describe('the balances of an account', () => {
  it.todo('are in BTC and in dollars with a price');
  it.todo('are in BTC, with no dollars, when only the price cannot be read');
  it.todo('are loading until the first read of the price has ended');
  it.todo('are not known, with the reason, without the coins, when the price is known');
  it.todo('are not known, with the reason, without the coins, when the price cannot be read');
  it.todo('are not known, with the reason, without the coins, when the price is still read');
  it.todo('have no available amount without a price while a coin is not checked');
  it.todo('are read again with one press');
  it.todo('of a list of accounts are not read every 30 seconds');
});

describe('a price that cannot be read', () => {
  it.todo('is read again every 30 seconds until there is one, with the balance on the screen');
  it.todo('gives the dollars once there is one, and is then not read again');
  it.todo('is not read again in a window nobody sees');
});
