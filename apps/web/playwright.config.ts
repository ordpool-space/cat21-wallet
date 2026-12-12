import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',

  // MSW, used via @msw/playwright is not fully isolated to an individual test,
  // so this settings must be disabled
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
    baseURL: 'http://localhost:4173',
    /* HACK -- Cat21: with no retries, a trace kept on failure is the trace of
       the one attempt there is.
    trace: 'on-first-retry', */
    trace: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: 'pnpm preview',
    url: 'http://localhost:4173',
    timeout: 120 * 1000,
    reuseExistingServer: !process.env.CI,
  },
});
