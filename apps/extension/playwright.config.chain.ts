import { defineConfig, devices } from '@playwright/test';

import { assertBrowserRunReleased, assertStackNamed } from './tests/browser-run';

/**
 * Chain-truth E2E config: drives the real wallet UI against a live regtest
 * chain (bitcoind + electrs + cat21-ord from ordpool-sdk/e2e/docker-compose.regtest.yml).
 *
 * Differs from `playwright.config.ts` in two ways:
 *   - NO `webServer`. The default config starts `dev:test-app` on :3000 to
 *     serve a dapp for the window-provider RPC specs. The chain specs never
 *     touch a dapp — they click the wallet's own popup UI — and :3000 is
 *     owned by electrs here, so a webServer would collide.
 *   - Scoped to `tests/specs/cat21-chain/`. Real fund → build → sign →
 *     broadcast → mine → index round-trips are minutes-long, so the timeout
 *     is generous and these never run in the fast unit/integration lane.
 *
 * CI runs it. By hand, once a run on this machine was agreed on, in a slot of its own
 * (`ordpool-sdk/scripts/e2e-slots.mjs`). `acquire` takes the slot and sets what
 * names the stack; start the stack in the same shell (see the spec header), and take it
 * down with `e2e-slots.mjs down "$E2E_SLOT" --force`:
 *   eval "$(node node_modules/ordpool-sdk/scripts/e2e-slots.mjs acquire --slot 0 --owner-pid $$)"
 *   BROWSER_RUN_RELEASED=1 E2E_ORDERBOOK_BACKEND_URL=<cat21-indexer backend> \
 *   PW_CHROMIUM_EXE=~/Library/Caches/ms-playwright/chromium-1234/chrome-mac/Chromium.app/Contents/MacOS/Chromium \
 *     pnpm --filter @leather.io/extension exec playwright test --config playwright.config.chain.ts
 */
assertBrowserRunReleased(process.env, process.argv);
assertStackNamed(process.env, process.argv);

/**
 * The per-wait bound. Playwright's own waits read it through `expect.timeout`;
 * the `ordpool-sdk/e2e` helpers that poll bitcoind, electrs and ord outside
 * Playwright read it from `ORDPOOL_E2E_TIMEOUT_MS`, which has no default there.
 */
const WAIT_TIMEOUT_MS = 30_000;
process.env.ORDPOOL_E2E_TIMEOUT_MS = String(WAIT_TIMEOUT_MS);

export default defineConfig({
  globalSetup: './tests/global-playwright-setup.js',
  testDir: './tests/specs/cat21-chain',
  // Real on-chain round-trips (fund, mine, electrs sync, cat21-ord index)
  // are slow; give each test room without inviting hangs.
  timeout: 180 * 1000,
  expect: { timeout: WAIT_TIMEOUT_MS },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [[process.env.CI ? 'github' : 'list']],
  use: {
    // With no retries the one attempt is the only one, so its trace is kept
    // when it fails; the lane uploads test-results.
    trace: 'retain-on-failure',
    // Every call that waits on the page ends within the lane's per-wait bound,
    // so none can hold a test until the context closes: Playwright makes
    // actionTimeout the context's default timeout, which bounds locator
    // actions (click, fill, isEnabled, textContent, ...), locator.waitFor and
    // context.waitForEvent alike. An action first waits for its element,
    // which is a wait like the others, so the bound is WAIT_TIMEOUT_MS, the
    // one expect and the regtest helpers already use. The trace of run
    // 50558057355 (attempt 1, the asset consent matrix row 1, 57 page
    // actions) has its slowest locator action at 345 ms, a click on
    // `cat21-list-home-button`; 30 s is about 87 times that.
    actionTimeout: WAIT_TIMEOUT_MS,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
