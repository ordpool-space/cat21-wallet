// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, with every route of its route table, the store with redux-persist, the
 *         queries and services behind the pages
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: each address of the route table opens its own page again after the password, and
 *         nothing else of that page is kept
 */
import { testPagesAfterPassword } from '@tests/unit/pages-after-password';

describe('a locked wallet this window read at its start', { timeout: 60_000 }, () => {
  testPagesAfterPassword('index');
});
