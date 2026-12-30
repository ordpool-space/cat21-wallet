import deepMerge from 'deepmerge';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ownComputerHosts, walletServers } from '@leather.io/models';

import { releaseIdentity, releaseKeyOf } from './release-identity.js';

/* HACK -- Cat21: dev extension public key pinned for stable chrome-extension://<id>/
 * The matching private key lives in .keys/cat21-wallet-dev.pem (gitignored).
 * Stable ID lets ADR-5 Native Messaging Host manifests hardcode allowed_origins.
 * If .keys/ is absent (clean checkouts, CI), we fall back to Chrome's per-install
 * random ID — NMH will not work in that case but builds still succeed. */
function loadDevExtensionKey() {
  try {
    const path = resolve(import.meta.dirname, '../../../.keys/cat21-wallet-dev.pub.b64');
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
}
const DEV_EXTENSION_KEY = loadDevExtensionKey();

/* HACK -- Cat21: which build it is, read from the environment. The manifest of
   any other build comes from `finishedManifest` too, so the names and icons of
   a build are in `devManifest` and `prodManifest`. Upstream:
const WALLET_ENVIRONMENT =
  process.env.WALLET_ENVIRONMENT === 'production' ? 'production' : 'development';
const IS_DEV = WALLET_ENVIRONMENT === 'development';
const PREVIEW_RELEASE = process.env.PREVIEW_RELEASE;
const TARGET_BROWSER = process.env.TARGET_BROWSER ?? 'chromium';
const environmentIcons = { development: { icons }, production: { icons } };
const defaultIconEnvironment = { development: icon, production: icon };
*/
const buildOfEnvironment = {
  // Manifest can only be prod or dev
  environment: process.env.WALLET_ENVIRONMENT === 'production' ? 'production' : 'development',
  isPreview: Boolean(process.env.PREVIEW_RELEASE),
  browser: process.env.TARGET_BROWSER ?? 'chromium',
  // The trusted build sets it for a tag (`extension:trusted-build.yml`).
  isPublishing: Boolean(process.env.IS_PUBLISHING),
};

function generateImageAssetUrlsWithSuffix(suffix = '') {
  return {
    128: `assets/icons/cat21-icon-128${suffix}.png`,
    256: `assets/icons/cat21-icon-256${suffix}.png`,
    512: `assets/icons/cat21-icon-512${suffix}.png`,
  };
}

/* HACK -- Cat21: `connect-src` and the host permissions come from the one table
   of servers (`packages/models/src/network/wallet-servers.ts`). A price and the
   socket of the transactions are one path; every other row is a path and what
   lies below it. The servers on this computer are allowed on every port,
   because a person can enter one. */
const purposesOfOnePath = ['price', 'price-history', 'transaction-socket'];
const remoteServers = walletServers
  .map(server => ({ server, address: new URL(server.url) }))
  .filter(({ address }) => !ownComputerHosts.includes(address.hostname));

const listedAddresses = remoteServers.map(({ server, address }) => {
  return purposesOfOnePath.includes(server.purpose)
    ? address.href
    : `${address.href.replace(/\/$/u, '')}/`;
});

const ownComputerAddresses = ownComputerHosts.flatMap(host => [
  `http://${host}:*`,
  `ws://${host}:*`,
]);

/* HACK -- Cat21: one policy for every build and browser. Each kind of request
   the wallet makes is named, everything else is refused. Firefox adds
   `upgrade-insecure-requests` to an extension without a policy of its own, which
   would turn the requests to this computer into https; this policy leaves it
   out. */
const contentSecurityPolicy = Object.entries({
  'default-src': ["'none'"],
  'connect-src': ["'self'", ...listedAddresses, ...ownComputerAddresses],
  'script-src': ["'self'", "'wasm-unsafe-eval'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'worker-src': ["'self'"],
  'object-src': ["'none'"],
  'frame-src': ["'none'"],
  'manifest-src': ["'none'"],
  'form-action': ["'none'"],
  'base-uri': ["'none'"],
  'frame-ancestors': ["'none'"],
})
  .map(([directive, sources]) => `${directive} ${sources.join(' ')};`)
  .join(' ');

const browserSpecificConfig = {
  firefox: {
    background: {
      scripts: ['background.js'],
    },
    browser_specific_settings: {
      gecko: {
        id: '{e22ae397-03d7-4622-bd8f-ecaca8c9b277}',
      },
    },
  },
  chromium: {
    background: {
      service_worker: 'background.js',
      type: 'module',
    },
    /* HACK -- Cat21: `URL.canParse` (requester-initial.ts) is there from Chrome
       120 on (https://chromestatus.com/feature/5123302532317184), and
       `chrome.runtime.getContexts` from 116 on. */
    minimum_chrome_version: '120',
  },
};

/* HACK -- Cat21: all brand strings + identity in this manifest are CAT-21 wallet.
 * Do not merge from upstream blindly. Conflicts on author/description/name/action.default_title/commands._execute_browser_action.description are expected and intentional.
 * `nativeMessaging` permission is required by ADR-5 (MCP server bridge via Chrome NMH). */
const manifest = {
  manifest_version: 3,
  author: 'ordpool-space',
  description: 'A hot wallet for active CAT-21 cat trading. Bitcoin mainnet.',
  permissions: ['contextMenus', 'storage', 'unlimitedStorage', 'notifications', 'nativeMessaging'],
  commands: {
    _execute_browser_action: {
      suggested_key: {
        default: 'Ctrl+Shift+B',
        mac: 'MacCtrl+Shift+B',
      },
      description: 'Opens CAT-21 wallet',
    },
  },
  /* HACK -- Cat21: the hosts of the table and this computer. With the
     permission the wallet reads an answer whose server does not name the
     extension in its CORS headers. Paths and ports do not count here; the
     policy above is what narrows a host. */
  host_permissions: [
    ...new Set(remoteServers.map(({ address }) => `https://${address.host}/*`)),
    ...ownComputerHosts.map(host => `http://${host}/*`),
  ],
  content_security_policy: { extension_pages: contentSecurityPolicy },
  web_accessible_resources: [{ resources: ['inpage.js'], matches: ['*://*/*'] }],
  action: {
    default_title: 'CAT-21 wallet',
    default_popup: 'action-popup.html',
  },
  options_ui: {
    page: 'index.html',
    open_in_tab: true,
  },
  content_scripts: [
    {
      run_at: 'document_start',
      js: ['content-script.js'],
      matches: ['*://*/*'],
      all_frames: true,
    },
  ],
};

const devManifest = {
  name: 'CAT-21 wallet Dev',
  ...(DEV_EXTENSION_KEY ? { key: DEV_EXTENSION_KEY } : {}),
  icons: generateImageAssetUrlsWithSuffix('-dev'),
  action: { default_icon: 'assets/icons/cat21-icon-128-dev.png' },
};

function prodManifest(isPreview) {
  const suffix = isPreview ? '-preview' : '';
  return {
    name: isPreview ? 'CAT-21 wallet Preview' : 'CAT-21 wallet',
    icons: generateImageAssetUrlsWithSuffix(suffix),
    action: { default_icon: `assets/icons/cat21-icon-128${suffix}.png` },
  };
}

/* HACK -- Cat21: the finished manifest of a build, as webpack writes it: nothing
   is added to it or changed in it afterwards (`architecture.spec.ts`), and
   `check-built-extension.js` compares the written file with it. `releaseKey` is
   the key of a released wallet (`release-identity.js`); no other build has it. */
export function finishedManifest(packageVersion, { browser, environment, isPreview, releaseKey }) {
  if (!packageVersion)
    throw new Error('Version number must be passed to `generateManifest` function');

  const version = packageVersion.includes('-') ? packageVersion.split('-')[0] : packageVersion;

  return deepMerge.all([
    { version },
    manifest,
    environment === 'development' ? devManifest : prodManifest(isPreview),
    browserSpecificConfig[browser],
    releaseKey ? { key: releaseKey } : {},
  ]);
}

export default function generateManifest(packageVersion) {
  return finishedManifest(packageVersion, {
    ...buildOfEnvironment,
    releaseKey: releaseKeyOf(buildOfEnvironment, releaseIdentity),
  });
}
