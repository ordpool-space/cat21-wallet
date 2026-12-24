import { defineConfig } from '@playwright/test';

import { assertBrowserRunReleased } from './apps/extension/tests/browser-run';

/**
 * No tests run from here: each app has a config of its own. A run started in this
 * directory meets the same condition as one started there.
 */
assertBrowserRunReleased(process.env, process.argv);

export default defineConfig({});
