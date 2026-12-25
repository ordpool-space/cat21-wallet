// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the result of a send is said once the wallet is open, whatever page is open then, and
 *         until then nothing of the payment is stored or shown
 */
import { testSendsAfterPassword } from '@tests/unit/sends-after-password';

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  testSendsAfterPassword('index');
});
