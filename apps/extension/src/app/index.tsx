/* HACK -- Cat21: Stacks off in cat21-wallet. First import, so the guard is in
   place before any other module of the popup is evaluated: no request of the
   popup reaches Hiro, BNS v2, Gamma or Sanity (see stacks-switched-off.ts). */
import '@shared/install-stacks-switch-off';

import { createRoot } from 'react-dom/client';

import ecc from '@bitcoinerlab/secp256k1';
import * as bitcoin from 'bitcoinjs-lib';

import { initiateLeatherSessionTrackingPort } from '@shared/analytics/session-duration-tracking';
import { initSentry } from '@shared/utils/analytics';
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { forgetKeysAfterMissedLock } from '@app/common/after-other-window';
import { persistAndRenderApp } from '@app/common/persistence';
import { keepWindowOfPage } from '@app/common/request-key';
import { forgetCoinOrderOnChange } from '@app/features/plain-send-coins/forget-coin-order';
import { store } from '@app/store';
// HACK -- Cat21: see its use below.
import { openLateWindow } from '@app/store/late-start';
import { restoreWalletSession } from '@app/store/session-restore';

import { App } from './app';
import { initAppServices } from './services/init-app-services';

// `bitcoinjs-lib` requires an elliptic curve library to be initialized, here we
// do it globally for the entire app.
bitcoin.initEccLib(ecc);

initAppServices();
initSentry();
warnUsersAboutDevToolsDangers();
/* HACK -- Cat21: the test builds alone set the debug tools (install-debug-tools.ts). Upstream:
setDebugOnGlobal();
*/
initiateLeatherSessionTrackingPort();
// HACK -- Cat21: the window of a site request is recorded before a route is shown.
keepWindowOfPage();
// HACK -- Cat21: the order of the coin checks goes with the account, the network and a lock.
forgetCoinOrderOnChange(store);
// HACK -- Cat21: before anything can be signed.
forgetKeysAfterMissedLock();
// HACK -- Cat21: a window whose storage answers late opens once it did.
openLateWindow();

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
