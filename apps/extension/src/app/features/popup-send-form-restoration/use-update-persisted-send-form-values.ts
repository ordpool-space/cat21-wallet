import { useEffect } from 'react';
import { useAsync } from 'react-async-hook';

import { getActiveTab } from '@shared/utils/get-active-tab';

import { isPopupMode } from '@app/common/utils';

// HACK -- Cat21: see its use below.
import { forgetTypedSend, keepTypedSend } from './typed-send';

/* HACK -- Cat21: with whether the form sends all there is. Upstream:
export function useUpdatePersistedSendFormValues() {
*/
export function useUpdatePersistedSendFormValues(isSendingMax = false) {
  const activeTab = useAsync(getActiveTab, []).result;

  function onFormStateChange(state: { recipient: string; amount: string | number }) {
    // HACK -- Cat21: the password page is told what stands here (`page-after-unlock.ts`).
    keepTypedSend({ ...state, isSendingMax });
    if (!isPopupMode() || !activeTab || !chrome.storage.session) return;
    void chrome.storage.session.set({ ['form-state-' + activeTab.id?.toString()]: state });
  }

  useEffect(
    () => () => {
      if (!isPopupMode()) return;
      if (!activeTab) return;
      if (!chrome.storage.session) return;
      void chrome.storage.session.remove('form-state-' + activeTab.id?.toString());
    },
    [activeTab]
  );

  // HACK -- Cat21: see keepTypedSend above.
  useEffect(() => forgetTypedSend, []);

  return { onFormStateChange };
}
