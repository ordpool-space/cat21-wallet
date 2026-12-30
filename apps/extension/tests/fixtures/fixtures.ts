import { BrowserContext, Page, type Request, test as base, chromium } from '@playwright/test';
import { GlobalPage } from '@tests/page-object-models/global.page';
import { HomePage } from '@tests/page-object-models/home.page';
import { OnboardingPage } from '@tests/page-object-models/onboarding.page';
import { SendPage } from '@tests/page-object-models/send.page';
import { SettingsPage } from '@tests/page-object-models/settings.page';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { netLogArgs } from 'ordpool-sdk/e2e';

import { monitorSocketLogKey } from '@shared/monitor-socket-log';
import { serverRefusalsKey, serverRefusedLogPrefix } from '@shared/server-guard';

import {
  browserLockArgs,
  installLiveNetStubs,
  isOutsideTestEnvironment,
  liveNetKey,
} from './live-net-stubs';
import { type ResponsePeer, liveRequestVerdict } from './live-request-verdict';

interface TestFixtures {
  context: BrowserContext;
  page: Page;
  extensionId: string;
  globalPage: GlobalPage;
  homePage: HomePage;
  onboardingPage: OnboardingPage;
  sendPage: SendPage;
  settingsPage: SettingsPage;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* HACK -- Cat21: a test of the native-messaging path installs a host. Chrome
   finds a host's manifest in the profile's own NativeMessagingHosts directory
   (chrome_paths.cc, DIR_USER_NATIVE_MESSAGING = DIR_USER_DATA), so such a test
   runs in a fresh profile directory that carries it. The manifest names the
   extension's id, which must be known before the browser starts: Chrome derives
   an unpacked extension's id from the manifest's public key when it has one
   (the dev key, scripts/generate-manifest.js), and from the extension's path
   otherwise (a checkout without .keys/, as in CI): the first 32 hex digits of
   the SHA-256, each mapped 0-f to a-p. The fixture checks the derived id
   against the one Chrome reports. */
function unpackedExtensionId(pathToExtension: string): string {
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(pathToExtension, 'manifest.json'), 'utf8')
  );
  const key =
    typeof manifest === 'object' && manifest !== null && 'key' in manifest
      ? manifest.key
      : undefined;
  const source =
    typeof key === 'string' ? Buffer.from(key, 'base64') : Buffer.from(pathToExtension);
  return createHash('sha256')
    .update(source)
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
}

interface TestOptions {
  /** Absolute path of an executable native host for `space.cat21.wallet`, or null for none. */
  nativeHostPath: string | null;
  /** Chrome keeps a page that was left for the way back, as it does for people; Playwright turns that off. */
  keepsLeftPages: boolean;
  /** Absolute path of the built extension to load instead of `dist`, or null: a copy a test may change. */
  extensionPath: string | null;
  /** Absolute path of a browser profile that stays after the test, or null for a fresh one: the next test goes on with it. */
  profilePath: string | null;
}

/**
 * The profile at `kept`, or a fresh one, without a spell check language: Chromium fetches the
 * dictionary of each listed language from a server of its own, also while the
 * spell check is off. It fills an empty list from `dictionary`, so both are empty.
 */
function profileDirectory(kept: string | null): string {
  const dir = kept ?? mkdtempSync(path.join(tmpdir(), 'cat21-profile-'));
  if (existsSync(path.join(dir, 'Default'))) return dir;
  mkdirSync(path.join(dir, 'Default'));
  writeFileSync(
    path.join(dir, 'Default', 'Preferences'),
    JSON.stringify({
      browser: { enable_spellchecking: false },
      spellcheck: { dictionaries: [], dictionary: '' },
    })
  );
  return dir;
}

function addNativeHost(dir: string, hostPath: string, extensionId: string) {
  mkdirSync(path.join(dir, 'NativeMessagingHosts'));
  writeFileSync(
    path.join(dir, 'NativeMessagingHosts', 'space.cat21.wallet.json'),
    JSON.stringify({
      name: 'space.cat21.wallet',
      description: 'CAT-21 wallet native host (test)',
      path: hostPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    })
  );
}

/**
 * Loads the extension into the browser context. Use this test function with
 * Playwright to avoid having to manually load the extension into the browser
 * context in each test. Created by following,
 * https://playwright.dev/docs/chrome-extensions
 */
/* HACK -- Cat21: the context takes the native-host option. Upstream:
export const test = base.extend<TestFixtures>({
  // Playwright always needs object destructuring for fixtures https://github.com/microsoft/playwright/issues/14590
  // eslint-disable-next-line no-empty-pattern
  context: async ({}, use, testInfo) => {
*/
export const test = base.extend<TestFixtures & TestOptions>({
  nativeHostPath: [null, { option: true }],
  keepsLeftPages: [false, { option: true }],
  extensionPath: [null, { option: true }],
  profilePath: [null, { option: true }],
  context: async (
    { nativeHostPath, keepsLeftPages, extensionPath, profilePath },
    use,
    testInfo
  ) => {
    // HACK -- Cat21: see `extensionPath`. Upstream:
    // const pathToExtension = path.join(__dirname, '../../dist');
    const pathToExtension = extensionPath ?? path.join(__dirname, '../../dist');
    /* HACK -- Cat21: PW_CHROMIUM_EXE lets a local run point at an
       already-installed Chrome-for-Testing binary (e.g. a newer revision
       than the one @playwright/test bundles) so the real-extension suite
       runs without re-downloading the pinned build. Unset in CI, where the
       bundled browser is provisioned fresh, so CI behaviour is unchanged.
       On macOS the Linux-only `--use-gl=egl` crashes the GPU process, so it
       is dropped when an override binary is supplied (local dev). */
    const overrideExe = process.env.PW_CHROMIUM_EXE || undefined;
    /* HACK -- Cat21: every test runs in a fresh profile of its own, except with `profilePath`, one with a
       native host in a profile that carries its manifest.
       Upstream:
    const context = await chromium.launchPersistentContext('', {
    */
    const expectedExtensionId = unpackedExtensionId(pathToExtension);
    const userDataDir = profileDirectory(profilePath);
    if (nativeHostPath) addNativeHost(userDataDir, nativeHostPath, expectedExtensionId);
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      permissions: ['clipboard-read'],
      ...(keepsLeftPages ? { ignoreDefaultArgs: ['--disable-back-forward-cache'] } : {}),
      ...(overrideExe ? { executablePath: overrideExe } : {}),
      args: [
        `--disable-extensions-except=${pathToExtension}`,
        `--load-extension=${pathToExtension}`,
        ...(overrideExe ? [] : ['--use-gl=egl']),
        // HACK -- Cat21: no host but loopback resolves (live-net-stubs.ts).
        ...browserLockArgs,
        // HACK -- Cat21: a Chrome net log per context when
        // ORDPOOL_E2E_NET_LOG_DIR is set, read by the SDK's check-net-log.mjs.
        ...netLogArgs('cat21-wallet'),
      ],
    });
    /* HACK -- Cat21: notifications start off. With them on, the service
       worker's transaction monitor opens a WebSocket for the wallet's
       addresses as soon as they exist, which no route sees; a test of the
       monitor turns them on itself. Written before any page of the wallet
       loads; `persist:root` merges over the defaults (redux-persist
       autoMergeLevel2), so only this setting changes. */
    let [extensionWorker] = context.serviceWorkers();
    if (!extensionWorker) extensionWorker = await context.waitForEvent('serviceworker');
    // HACK -- Cat21: the host manifest names the derived id; a different one
    // would leave the extension without its host and the test without a cause.
    const actualExtensionId = new URL(extensionWorker.url()).host;
    if (nativeHostPath && actualExtensionId !== expectedExtensionId) {
      throw new Error(
        `the native host manifest names ${expectedExtensionId}, Chrome loaded the extension as ${actualExtensionId}`
      );
    }
    await extensionWorker.evaluate(
      async ({ state, staysAfterwards }) => {
        // A profile that stays can have a stored wallet, which keeps its own settings.
        const { 'persist:root': stored } = await chrome.storage.local.get('persist:root');
        if (!staysAfterwards || !stored) await chrome.storage.local.set({ 'persist:root': state });
      },
      {
        state: {
          settings: { isNotificationsEnabled: false },
          _persist: { version: 3, rehydrated: true },
        },
        staysAfterwards: profilePath !== null,
      }
    );
    /* HACK -- Cat21: live-network guard (audit T11). HQ: no test talks to a
       real system. `installLiveNetStubs` answers every non-local request no
       spec route handled, from captured fixtures, and reports the ones it has
       no fixture for. Independently, every finished request whose RESPONSE
       came from a non-loopback peer is live: a route-fulfilled response has no
       server address, so a stub or a spec's rewrite to a local service is not
       live, and only traffic that bypassed every route is. Either kind fails
       the test at teardown, with no allowance for "expected" hosts. Each
       test also gets the list attached and prints one LIVE-NET line. */
    const liveRequests = new Set<string>();
    const unstubbedRequests = new Set<string>();
    const servedStubs = new Set<string>();
    /* The requests a stub answered. When a page closes meanwhile, the browser
       may send such a request itself: no host but loopback resolves
       (`browserLockArgs`), and the run's net log is checked for any other. */
    const stubbedRequests = new WeakSet<Request>();
    const pending: Promise<void>[] = [];
    await installLiveNetStubs(
      context,
      key => unstubbedRequests.add(key),
      (stubKey, request) => {
        servedStubs.add(stubKey);
        stubbedRequests.add(request);
      }
    );
    /* HACK -- Cat21: the extension refuses every request to a server outside
       its list before it is sent (src/shared/server-guard.ts). Such a request
       never reaches the network, so the live-net guard cannot see it; this
       does. A refusal means a caller asks a server it should not, so it fails
       the test like a live request.
       Pages: their console lines, through the context's `console` event. The
       service worker starts before this fixture can subscribe, so its
       refusals are read at teardown from the list the guard keeps on `self`. */
    const serverRefusals = new Set<string>();
    context.on('console', message => {
      const text = message.text();
      if (text.startsWith(serverRefusedLogPrefix)) serverRefusals.add(text);
    });
    context.on('requestfinished', request => {
      const url = new URL(request.url());
      if (!url.protocol.startsWith('http')) return;
      const key = liveNetKey(request.method(), url);
      async function readPeer(): Promise<ResponsePeer> {
        try {
          const response = await request.response();
          const peer = response ? await response.serverAddr() : null;
          return peer ? { address: peer.ipAddress } : 'none';
        } catch {
          // Its page closed meanwhile. The verdict below keeps such a request
          // as one that may have been live, unless its URL names this machine
          // or a stub took it.
          return 'unreadable';
        }
      }
      pending.push(
        readPeer().then(peer => {
          const verdict = liveRequestVerdict(url, peer);
          if (verdict === 'live') liveRequests.add(key);
          // One a stub took is left to the browser lock and the net-log check.
          if (verdict === 'unresolved' && !stubbedRequests.has(request)) {
            liveRequests.add(`${key} (unresolved)`);
          }
        })
      );
    });
    await use(context);
    await Promise.all(pending);
    // The extension's own service worker only: a web page a test visits can
    // register one too, and that one has no guard. An MV3 worker that idled
    // out and restarted starts a fresh list, so this reads what the current
    // instance refused; its page-side twin is the console listener above.
    const workerErrors: string[] = [];
    // HACK -- Cat21: what the transaction monitor's socket list says (below).
    const outsideSockets = new Set<string>();
    const monitorErrors: string[] = [];
    for (const worker of context.serviceWorkers()) {
      if (!worker.url().startsWith('chrome-extension://')) continue;
      /* HACK -- Cat21: every WebSocket the transaction monitor tried
         (src/shared/monitor-socket-log.ts). One outside this machine fails
         the test, a failed attempt included. */
      let sockets: unknown;
      try {
        sockets = await worker.evaluate(key => Reflect.get(globalThis, key), monitorSocketLogKey);
      } catch (error) {
        monitorErrors.push(
          `the service worker ${worker.url()} stopped before its monitor socket list was read: ${String(error)}`
        );
      }
      if (Array.isArray(sockets)) {
        for (const socket of sockets) {
          const url = String(socket);
          // An unreadable URL is not known to be inside, so it counts as outside.
          if (!URL.canParse(url) || isOutsideTestEnvironment(new URL(url))) outsideSockets.add(url);
        }
      } else if (monitorErrors.length === 0) {
        monitorErrors.push(
          `the service worker ${worker.url()} has no transaction monitor socket list (${monitorSocketLogKey} missing)`
        );
      }
      try {
        const recorded: unknown = await worker.evaluate(
          key => Reflect.get(globalThis, key),
          serverRefusalsKey
        );
        if (Array.isArray(recorded)) {
          for (const entry of recorded) serverRefusals.add(String(entry));
        } else {
          workerErrors.push(
            `the service worker ${worker.url()} has no guard around its requests (${serverRefusalsKey} missing)`
          );
        }
      } catch (error) {
        workerErrors.push(
          `the service worker ${worker.url()} stopped before its list of refused servers was read: ${String(error)}`
        );
      }
    }
    const live = [...liveRequests].sort();
    const unstubbed = [...unstubbedRequests].sort();
    const served = [...servedStubs].sort();
    const refusedServers = [...serverRefusals].sort();
    await testInfo.attach('live-network-requests', {
      body: JSON.stringify({ live, unstubbed, refusedServers, served }, null, 2),
      contentType: 'application/json',
    });
    // eslint-disable-next-line no-console
    console.log(
      `LIVE-NET ${testInfo.titlePath.join(' > ')} :: ${JSON.stringify({ live, unstubbed, refusedServers, served })}`
    );
    await context.close();
    // HACK -- Cat21: the profile is ours to remove.
    if (!profilePath) rmSync(userDataDir, { recursive: true, force: true });
    await context.browser()?.close();
    if (live.length > 0 || unstubbed.length > 0) {
      throw new Error(
        `This test reached the network outside the stubs (tests/fixtures/live-net-stubs.ts). ` +
          `Live: ${JSON.stringify(live)}. Unstubbed (aborted): ${JSON.stringify(unstubbed)}.`
      );
    }
    // HACK -- Cat21: the transaction monitor's socket list (above).
    if (outsideSockets.size > 0) {
      throw new Error(
        `The transaction monitor tried a WebSocket outside the test environment: ` +
          JSON.stringify([...outsideSockets].sort())
      );
    }
    if (monitorErrors.length > 0) {
      throw new Error(`Transaction monitor socket check: ${monitorErrors.join('; ')}.`);
    }
    if (workerErrors.length > 0) {
      throw new Error(`Server guard check: ${workerErrors.join('; ')}.`);
    }
    if (refusedServers.length > 0) {
      throw new Error(
        `A caller asked a server that is not on the wallet's list (src/shared/server-guard.ts): ` +
          JSON.stringify(refusedServers)
      );
    }
  },
  page: async ({ context }, use) => {
    const pages = context.pages();
    const page = pages.length > 0 ? pages[0] : await context.newPage();
    await page.addStyleTag({
      content: `
        *, *::before, *::after {
          animation-duration: 0s !important;
          animation-delay: 0s !important;
          transition-duration: 0s !important;
          transition-delay: 0s !important;
        }
      `,
    });
    await use(page);
  },
  extensionId: async ({ context }, use) => {
    let [background] = context.serviceWorkers();
    if (!background) background = await context.waitForEvent('serviceworker');
    const extensionId = background.url().split('/')[2];
    await use(extensionId);
  },
  globalPage: async ({ page }, use) => {
    await use(new GlobalPage(page));
  },
  homePage: async ({ page }, use) => {
    await use(new HomePage(page));
  },
  onboardingPage: async ({ page }, use) => {
    await use(new OnboardingPage(page));
  },
  sendPage: async ({ page }, use) => {
    await use(new SendPage(page));
  },
  settingsPage: async ({ page }, use) => {
    await use(new SettingsPage(page));
  },
});
