import { describe, it } from 'vitest';

describe('the page of bitcoin', () => {
  it.todo('has the balance, the price and the history in dollars with a price');
  it.todo('has the balance in BTC, and nothing about dollars or a price, without one');
  it.todo('is not shown when the coins cannot be read, with a price and without');
});

describe('the history on the page of bitcoin', () => {
  it.todo('has the dollars first, and the amount in BTC below, with a price');
  it.todo('has the amount in BTC alone, with its sign and its unit, without a price');
});
