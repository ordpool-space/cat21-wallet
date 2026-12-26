import { expect, it } from 'vitest';

import provider from '../dist/injected-provider.js';

function evalScript() {
  // Add window here as a global variable for eval
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const window = {};
  const initializedProvider = provider({ branch: '', commitSha: '', version: '' });
  eval(initializedProvider);
}
/* HACK -- Cat21: as a test, so the run reports it. Upstream:
evalScript();
*/
it('runs where the page has a window and nothing in it', () => {
  expect(evalScript).not.toThrow();
});
