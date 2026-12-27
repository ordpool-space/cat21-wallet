import { describe, it } from 'vitest';

describe('a request of a site', () => {
  it.todo('has a row for each method the wallet answers');
  it.todo('that needs a connection hears code 16 without one, and no window opens');
  it.todo('opens its window once the site is connected');
  it.todo('that needs no connection is answered without one');
  it.todo('hears code 16 before anything about its parameters');
  it.todo('counts for the origin the browser names, whatever the request says');
  it.todo('of a frame with an origin of its own does not count as the page around it');
  it.todo('is not connected while the list cannot be read or has another shape');
  it.todo('is not connected with an entry of another wallet, nor without a wallet');
});

describe('the list', () => {
  it.todo('takes a site, its account and the time, once for each site');
  it.todo('takes nothing for another wallet than the stored one');
  it.todo('takes no page without an address of its own');
  it.todo('stays as it is when it cannot be read or written, and the window hears that');
  it.todo('loses a site from the next request on');
  it.todo('goes with the wallet, in the same step');
  it.todo('is written only by the service worker, for its own pages');
});
