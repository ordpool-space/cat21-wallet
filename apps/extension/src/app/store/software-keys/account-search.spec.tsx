// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, the store with redux-persist, the search for
 *         accounts with a history, the client of the bitcoin API
 * Faked:  chrome, the network (it answers what an address was used for), argon2
 * Proves: a restored wallet gets all its accounts, also when the search for them did not end
 *         the first time, and only our server is asked for them
 */
import { describe, it } from 'vitest';

describe('the accounts of a restored wallet', () => {
  it.todo('are all there after the next opening when the server did not answer at first');
  it.todo('are all there after the next opening when the window closed during the search');
  it.todo('are asked of our server alone in the window of a site that named testnet4');
  it.todo('are searched for until a search ended, and not again after it');
  it.todo('are searched for once in a window, also when the server does not answer');
  it.todo('are not searched for later in the window of a request');
});

describe('a search made up for', () => {
  it.todo('keeps an account the person added meanwhile, and the chosen one');
  it.todo('gives nothing to a wallet that took the place of the restored one');
  it.todo('gives nothing back to a wallet that was removed');
  it.todo('is not noted for a new wallet');
  it.todo('is noted in the step that stores the restored wallet');
});
