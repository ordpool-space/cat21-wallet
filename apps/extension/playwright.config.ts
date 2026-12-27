import { defineConfig, devices } from '@playwright/test';

import { assertBrowserRunReleased } from './tests/browser-run';
import { readTestAppPort } from './tests/test-app-port';

// HACK -- Cat21: tests in a browser run in CI.
assertBrowserRunReleased(process.env, process.argv);

const testAppPort = readTestAppPort(process.env.TEST_APP_PORT);

/**
 * See https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  globalSetup: './tests/global-playwright-setup.js',
  testDir: './tests',
  // The cat21-chain/ chain-truth specs need a live regtest stack (bitcoind +
  // rbitcoin + cat21-ord) and run via playwright.config.chain.ts, NOT here. The
  // CI caps lane invokes `playwright test tests/specs/cat21`, whose path filter
  // also prefix-matches `tests/specs/cat21-chain/`; ignore them so that lane
  // never tries to run them without the stack.
  testIgnore: ['**/cat21-chain/**'],
  timeout: 30 * 1000,
  expect: { timeout: 5000 },
  // Extensions live cross-worker meaning `chrome.storage` is shared. Disabling
  // `fullyParallel` means fewer tests run at the same time, but ensures a
  // truely new context is used each time
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  /* HACK -- Cat21: no retries, in CI either. A test that passes only on a
     retry hides a defect; a red attempt is reported as red.
  retries: process.env.CI ? 2 : 0, */
  retries: 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [
    [process.env.CI ? 'github' : 'list'],
    [process.env.CI ? 'blob' : 'html', { open: 'never' }],
  ],
  use: {
    // Traces are heavy so we want to use them sparingly, but having full trace
    // to reference of the latest dev build is useful to inspect.
    /* HACK -- Cat21: with no retries, a trace kept on failure is the trace of
       the one attempt there is; test-results uploads it.
    trace: process.env.BRANCH_NAME === 'dev' ? 'on' : 'on-first-retry', */
    trace: process.env.BRANCH_NAME === 'dev' ? 'on' : 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm dev:test-app',
    /* HACK -- Cat21: `TEST_APP_PORT` moves the test app to a free port; the
       specs keep its address, the browser is led there (live-net-stubs.ts).
    port: 3000, */
    port: testAppPort,
    env: { PORT: String(testAppPort) },
    timeout: 15000,
  },
});
