import { afterEach, describe, expect, test, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

vi.mock('@background/popup', () => ({ popup: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

/**
 * The testing build (TEST_ENV=true) opens a request as a page instead of the
 * popup. The caller watches `chrome.windows.onRemoved` for the id it gets back
 * to answer a closed request with USER_REJECTION, so that id must be a window's.
 */
describe('triggerRequestPopupWindowOpen in the testing build', () => {
  test('opens the request in a window whose id the close listener can see', async () => {
    vi.stubEnv('TEST_ENV', 'true');
    const windowsCreate = vi.fn(() => Promise.resolve({ id: 31, tabs: [{ id: 77 }] }));
    const tabsCreate = vi.fn(() => Promise.resolve({ id: 77, windowId: 31 }));
    vi.stubGlobal('chrome', {
      runtime: { getURL: (path: string) => `chrome-extension://ext/${path}` },
      windows: { create: windowsCreate },
      tabs: { create: tabsCreate },
    });
    const { triggerRequestPopupWindowOpen } = await import('./rpc-request-utils');

    const opened = await triggerRequestPopupWindowOpen(
      RouteUrls.RpcSignPsbt,
      new URLSearchParams('requestId=r1')
    );

    expect(opened.id).toBe(31);
    expect(windowsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `chrome-extension://ext/index.html#${RouteUrls.RpcSignPsbt}?requestId=r1`,
      })
    );
    expect(tabsCreate).not.toHaveBeenCalled();
  });
});
