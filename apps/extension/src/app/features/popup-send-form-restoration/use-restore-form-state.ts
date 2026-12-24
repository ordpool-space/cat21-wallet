import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';

// HACK -- Cat21: see takeUpForm.
import { logger } from '@shared/logger';
import { ownWalletId, whileOwnWallet } from '@shared/storage/wallet-of-window';
import { getActiveTab } from '@shared/utils/get-active-tab';

/* HACK -- Cat21: see useRestoreFormState. Upstream:
import { useOnMount } from '@app/common/hooks/use-on-mount';
*/
import { isPopupMode } from '@app/common/utils';
import { useHasStateRehydrated } from '@app/store';

import { useFilledInFor } from './use-filled-in-for';

// Would rather use the `useAsync` hook to call this promise, however this is
// excuted later in the lifecycle of the app, which causes the homepage to
// render first.
let currentTabId = 0;
async function run() {
  const tab = await getActiveTab();
  // Tab can sometimes be undefined in mobile extension environments
  // https://trust-machines.sentry.io/issues/3999731741/?project=4504204000952320

  if (!tab) return;
  currentTabId = tab.id ?? 0;
}
void run();

/* HACK -- Cat21: a form is taken up only for the wallet, the account and the network it was
   filled in for, and goes when one of them is another. An old window takes up and removes none. */
async function takeUpForm(key: string, inUse: () => string) {
  const kept = (await chrome.storage.session.get(key))[key];
  if (kept === undefined) return null;
  if (kept.walletId && kept.walletId === ownWalletId() && kept.filledInFor === inUse())
    return kept.form;
  await chrome.storage.session.remove(key);
  return null;
}

export function useRestoreFormState() {
  const navigate = useNavigate();
  // HACK -- Cat21: the account and the network in use, also once the storage was read.
  const inUse = useFilledInFor();
  const latest = useRef(inUse);
  useEffect(() => {
    latest.current = inUse;
  }, [inUse]);

  /* HACK -- Cat21: before the stored state is loaded, the account and the network in use are
     not known. Upstream:
  useOnMount(async () => {
    if (!isPopupMode() || !currentTabId || !chrome.storage.session) return;
    const key = 'form-state-' + currentTabId.toString();
    const state = await chrome.storage.session.get('form-state-' + currentTabId.toString());
    const persistedState = state[key];
    if (!persistedState || !persistedState.symbol) return;
    void navigate('send/' + persistedState.symbol, { state: persistedState });
  });
  */
  const hasLoaded = useHasStateRehydrated();
  const hasLooked = useRef(false);
  useEffect(() => {
    if (!hasLoaded || hasLooked.current) return;
    hasLooked.current = true;
    if (!isPopupMode() || !currentTabId || !chrome.storage.session) return;
    const key = 'form-state-' + currentTabId.toString();
    whileOwnWallet(() => takeUpForm(key, () => latest.current))
      .then(form => {
        if (form?.symbol) void navigate('send/' + form.symbol, { state: form });
      })
      .catch((error: unknown) =>
        logger.error('The kept form was not read', { error: String(error) })
      );
  }, [hasLoaded, navigate]);
}
