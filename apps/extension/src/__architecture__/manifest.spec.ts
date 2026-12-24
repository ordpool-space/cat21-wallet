import { afterEach, describe, expect, test, vi } from 'vitest';

async function manifestFor(browser: string | undefined) {
  vi.resetModules();
  vi.stubEnv('TARGET_BROWSER', browser);
  const { default: generateManifest } = await import('../../scripts/generate-manifest.js');
  return generateManifest('1.2.3');
}

afterEach(() => vi.unstubAllEnvs());

describe('the oldest Chrome the wallet runs in', () => {
  test.each([undefined, 'chromium'])('is named for Chromium (TARGET_BROWSER=%s)', async browser => {
    expect(await manifestFor(browser)).toMatchObject({ minimum_chrome_version: '120' });
  });

  test('is not named for Firefox', async () => {
    const manifest = await manifestFor('firefox');
    expect(manifest).toHaveProperty('browser_specific_settings.gecko.id');
    expect(manifest).not.toHaveProperty('minimum_chrome_version');
  });
});

test.each([undefined, 'chromium', 'firefox'])(
  'a site can load the inpage script and none of our pages (TARGET_BROWSER=%s)',
  async browser => {
    expect(await manifestFor(browser)).toHaveProperty('web_accessible_resources', [
      { resources: ['inpage.js'], matches: ['*://*/*'] },
    ]);
  }
);
