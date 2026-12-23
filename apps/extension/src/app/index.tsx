/* HACK -- Cat21: first import, so the guard is in place before any other module
   of a page is evaluated: a page asks no server outside the wallet's list
   (see server-guard.ts). */
import '@shared/install-server-guard';

import { createRoot } from 'react-dom/client';

import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';

import { initiateLeatherSessionTrackingPort } from '@shared/analytics/session-duration-tracking';
// HACK -- Cat21: a page asks the servers of its own network.
import { askServersOf } from '@shared/server-guard';
import { initSentry } from '@shared/utils/analytics';
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { persistAndRenderApp } from '@app/common/persistence';
import { keepWindowOfPage } from '@app/common/request-key';
import { store } from '@app/store';
import { selectCurrentNetwork } from '@app/store/networks/networks.selectors';
import { restoreWalletSession } from '@app/store/session-restore';

import { App } from './app';
import { initAppServices } from './services/init-app-services';

// `bitcoinjs-lib` requires an elliptic curve library to be initialized, here we
// do it globally for the entire app.
bitcoin.initEccLib(ecc);

// HACK -- Cat21: the network the page is on, the one a site's request names included.
askServersOf(() => selectCurrentNetwork(store.getState()).chain.bitcoin);
initAppServices();
initSentry();
warnUsersAboutDevToolsDangers();
/* HACK -- Cat21: the test builds alone set the debug tools (install-debug-tools.ts). Upstream:
setDebugOnGlobal();
*/
initiateLeatherSessionTrackingPort();
// HACK -- Cat21: the window of a site request is recorded before a route is shown.
keepWindowOfPage();

declare global {
  interface Window {
    __APP_VERSION__: string;
  }
}

window.__APP_VERSION__ = VERSION;

async function renderApp() {
  await restoreWalletSession();
  const container = document.getElementById('app');
  return createRoot(container!).render(<App />);
}

persistAndRenderApp(renderApp);
