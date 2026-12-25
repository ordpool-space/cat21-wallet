import { useNavigate } from 'react-router';

// HACK -- Cat21: see its use below.
import { storedWalletId } from '@shared/storage/wallet-of-window';
import { getActiveTab } from '@shared/utils/get-active-tab';

import { useOnMount } from '@app/common/hooks/use-on-mount';
import { isPopupMode } from '@app/common/utils';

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

export function useRestoreFormState() {
  const navigate = useNavigate();

  useOnMount(async () => {
    if (!isPopupMode() || !currentTabId || !chrome.storage.session) return;
    const key = 'form-state-' + currentTabId.toString();
    const state = await chrome.storage.session.get('form-state-' + currentTabId.toString());
    /* HACK -- Cat21: a form is taken up only for the wallet it was filled in with. Upstream:
    const persistedState = state[key];
    */
    const kept = state[key];
    if (!kept?.walletId || kept.walletId !== (await storedWalletId())) return;
    const persistedState = kept.form;
    if (!persistedState || !persistedState.symbol) return;
    void navigate('send/' + persistedState.symbol, { state: persistedState });
  });
}
