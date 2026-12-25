import { useEffect } from 'react';
import { useAsync } from 'react-async-hook';

// HACK -- Cat21: see onFormStateChange.
import { logger } from '@shared/logger';
import { ownWalletId, whileOwnWallet } from '@shared/storage/wallet-of-window';
import { getActiveTab } from '@shared/utils/get-active-tab';

import { isPopupMode } from '@app/common/utils';

// HACK -- Cat21: see its use below.
import { forgetTypedSend, keepTypedSend } from './typed-send';

// HACK -- Cat21: see onFormStateChange.
function keepInTurn(step: () => Promise<void>) {
  whileOwnWallet(step).catch((error: unknown) =>
    logger.error('The form was not kept', { error: String(error) })
  );
}

/* HACK -- Cat21: with whether the form sends all there is. Upstream:
export function useUpdatePersistedSendFormValues() {
*/
export function useUpdatePersistedSendFormValues(isSendingMax = false) {
  const activeTab = useAsync(getActiveTab, []).result;

  function onFormStateChange(state: { recipient: string; amount: string | number }) {
    // HACK -- Cat21: the password page is told what stands here (`page-after-unlock.ts`).
    keepTypedSend({ ...state, isSendingMax });
    if (!isPopupMode() || !activeTab || !chrome.storage.session) return;
    /* HACK -- Cat21: only beside the wallet of this window, and one step after the other. Upstream:
    void chrome.storage.session.set({ ['form-state-' + activeTab.id?.toString()]: state });
    */
    keepInTurn(() =>
      chrome.storage.session.set({
        ['form-state-' + activeTab.id?.toString()]: { walletId: ownWalletId(), form: state },
      })
    );
  }

  useEffect(
    () => () => {
      if (!isPopupMode()) return;
      if (!activeTab) return;
      if (!chrome.storage.session) return;
      /* HACK -- Cat21: see onFormStateChange. Upstream:
      void chrome.storage.session.remove('form-state-' + activeTab.id?.toString());
      */
      keepInTurn(() => chrome.storage.session.remove('form-state-' + activeTab.id?.toString()));
    },
    [activeTab]
  );

  // HACK -- Cat21: see keepTypedSend above.
  useEffect(() => forgetTypedSend, []);

  return { onFormStateChange };
}
