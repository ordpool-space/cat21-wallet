import type { Page } from '@playwright/test';

/* HACK -- Cat21: no feature flag is switched on for a test. */

const launchDarklyGoals = '**/sdk/goals/**';
const launchDarklyEvalx = '**/sdk/evalx/**';
const launchDarklyStream = '**/eval/**';

const flagData = {};

export async function mockLaunchDarkly(page: Page) {
  await page.route(launchDarklyGoals, route =>
    route.fulfill({
      json: [],
    })
  );
  await page.route(launchDarklyEvalx, route =>
    route.fulfill({
      json: flagData,
    })
  );
  await page.route(launchDarklyStream, route =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: ['event: put', `data: ${JSON.stringify(flagData)}`, '', ''].join('\n'),
    })
  );
}
