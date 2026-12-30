import { type ReactNode, createContext, useContext, useState } from 'react';
import { useStore } from 'react-redux';
import { type Location, Navigate, useLocation, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
import { oldWindow } from '@shared/storage/wallet-of-window';

import { useOnMount } from '@app/common/hooks/use-on-mount';
import { initialSearchParams } from '@app/common/initial-search-params';
import { reloadWindow } from '@app/common/reload-window';
import { typedSend } from '@app/features/popup-send-form-restoration/typed-send';
import type { RootState } from '@app/store';

import { pageFromUnlockState, stateForUnlock } from './page-after-unlock';

const OpenPage = createContext<Location | null>(null);

/** Around all pages: the page behind an overlay is told its own location, not the window's. */
export function OpenPageProvider({ children }: { children: ReactNode }) {
  return <OpenPage.Provider value={useLocation()}>{children}</OpenPage.Provider>;
}

/** Reads what the password page is told of the page that is open. */
export function useStateForUnlock() {
  const own = useLocation();
  const page = useContext(OpenPage) ?? own;
  const store = useStore<RootState>();
  return () => stateForUnlock({ ...page, state: typedSend() ?? page.state }, store.getState());
}

function AskForPassword() {
  const readState = useStateForUnlock();
  // Read once: the page goes as this appears, and what was typed there with it.
  const [state] = useState(readState);
  return <Navigate to={RouteUrls.Unlock} replace state={state} />;
}

/** Asks for the password in place of the page that is open, and tells it which one that is. */
export function ToUnlock() {
  // Another page that opens before the password page is drawn is a page of its own.
  return <AskForPassword key={useLocation().key} />;
}

function LeadOn() {
  const { state } = useLocation();
  const navigate = useNavigate();
  const store = useStore<RootState>();
  useOnMount(async () => {
    const { pathname, search = '', state: entries } = pageFromUnlockState(state, store.getState());
    await navigate({ pathname, search }, { replace: true, state: entries });
    // A request is read from the address the window was loaded with.
    const isLoadedWith = new URLSearchParams(search).toString() === initialSearchParams.toString();
    // An old window stays: it may be the only place with the Secret Key of its wallet.
    if (search !== '' && !isLoadedWith && oldWindow() === null) reloadWindow();
  });
  return null;
}

/** In place of the password page once the wallet is open: the page that was open before. */
export function FromUnlock() {
  // Two entries of the history may be this page. Each leads on by itself, also when the second
  // one is reached before the page the first one leads to is drawn.
  return <LeadOn key={useLocation().key} />;
}
