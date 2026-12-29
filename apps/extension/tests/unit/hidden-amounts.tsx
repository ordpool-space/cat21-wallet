import type { ReactNode } from 'react';
import { Provider } from 'react-redux';

import * as RadixTooltip from '@radix-ui/react-tooltip';
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { fireEvent } from '@testing-library/react';

import { settingsSlice } from '@app/store/settings/settings.slice';

import { amountsIn } from './amounts-in';

/** The settings of a wallet, with its amounts hidden or shown. */
export function settingsWith({ isHidden }: { isHidden: boolean }) {
  const store = configureStore({ reducer: combineReducers({ settings: settingsSlice.reducer }) });
  if (isHidden) store.dispatch(settingsSlice.actions.togglePrivateMode());
  return store;
}

interface WalletSettingsProps {
  store: ReturnType<typeof settingsWith>;
  children: ReactNode;
}

/** The settings and the tooltips every page of the wallet has around it. */
export function WalletSettings({ store, children }: WalletSettingsProps) {
  return (
    <Provider store={store}>
      <RadixTooltip.Provider>{children}</RadixTooltip.Provider>
    </Provider>
  );
}

/** jsdom has none; an open tooltip measures itself with it. */
export function letTooltipsOpen() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
}

/** The document as it is now: its HTML, its text across elements, and what the fields hold. */
function everythingWritten() {
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input, textarea'
  );
  return [
    document.documentElement.outerHTML,
    document.body.textContent ?? '',
    ...[...fields].map(field => field.value),
  ];
}

/**
 * Which of `amounts` are anywhere in the document: seen or not, in an attribute, in a field, or
 * in a tooltip, each of which is opened.
 */
export function amountsOnPage(amounts: string[]) {
  const written = everythingWritten();
  for (const trigger of document.querySelectorAll('[data-state]')) {
    fireEvent.focus(trigger);
    written.push(...everythingWritten());
    fireEvent.blur(trigger);
  }
  return amountsIn(written, amounts);
}
