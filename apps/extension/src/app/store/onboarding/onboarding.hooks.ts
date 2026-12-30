import { useEffect, useRef } from 'react';
// HACK -- Cat21: useLocation, see useOnFinishedOnboarding.
import { useLocation, useNavigate } from 'react-router';

import { isDefined } from '@leather.io/utils';

import { useLocationState } from '@app/common/hooks/use-location-state';
// HACK -- Cat21: see useOnFinishedOnboarding.
import { isOpenEntry } from '@app/common/open-page';

export function useOnFinishedOnboarding(fn: () => void) {
  const hasCalledFn = useRef(false);
  const fromOnboarding = useLocationState('fromOnboarding');
  const navigate = useNavigate();
  const { key } = useLocation();

  useEffect(() => {
    /* HACK -- Cat21: a person may have opened another page before this runs. That page stays, and
       the way back to this one ends the onboarding. Upstream:
    if (fromOnboarding && !hasCalledFn.current) {
    */
    if (fromOnboarding && !hasCalledFn.current && isOpenEntry(key)) {
      hasCalledFn.current = true;
      fn();
      void navigate('/', { replace: true, state: { fromOnboarding: false } });
    }
    // HACK -- Cat21: with the key. Upstream: }, [fn, fromOnboarding, navigate]);
  }, [fn, fromOnboarding, key, navigate]);
}

const leatherDomains = ['leather.io', 'app.leather.io', 'app.staging.leather.io'];

export async function refreshLeatherTabs() {
  if (!chrome.tabs) return;
  const tabs = await chrome.tabs.query({});

  tabs
    .filter(tab => {
      if (!tab.url) return false;
      const hostname = new URL(tab.url).hostname;
      return leatherDomains.includes(hostname) && isDefined(tab.id);
    })
    .map(tab => ({ tabId: tab.id ?? 0 }))
    .forEach(({ tabId }) => chrome.tabs.reload(tabId, { bypassCache: true }));
}
