/**
 * @test-kind integration
 * Real:   redux-persist with the settings of the wallet, the storage it writes through
 * Faked:  chrome.storage, the lock manager, the clock
 * Proves: a stored state is one the window had, also when the window goes on while it waits
 */
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { browserStorage, lockManager } from '@tests/unit/browser-storage';
import { persistReducer, persistStore } from 'redux-persist';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { storage } from './storage-driver';
import { endStart } from './wallet-of-window';

let browser: ReturnType<typeof browserStorage>;
beforeEach(() => {
  vi.useFakeTimers();
  browser = browserStorage();
  vi.stubGlobal('chrome', { storage: browser.chromeStorage });
  vi.stubGlobal('navigator', { locks: lockManager() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function count(state = 0, { type }: { type: string }) {
  return type === 'count' ? state + 1 : state;
}
/** What was written of the two slices, one write after the other. */
function written() {
  return browser.local.writes.map(items => {
    const root = items['persist:root'];
    return typeof root === 'object' && root !== null && 'settings' in root && 'active' in root
      ? [root.settings, root.active]
      : root;
  });
}

it('a state is stored as it was when its write was asked for', async () => {
  const store = configureStore({
    reducer: persistReducer(
      { key: 'root', storage, serialize: false },
      combineReducers({ settings: count, active: count })
    ),
    middleware: getDefault => getDefault({ serializableCheck: false }),
  });
  persistStore(store);
  await vi.runAllTimersAsync();
  endStart('loaded');
  browser.local.writes.length = 0;

  const read = Promise.withResolvers<void>();
  browser.local.before.set('get', () => read.promise);
  store.dispatch({ type: 'count' });
  await vi.runAllTimersAsync();
  // The first state waits for the storage; the next one is taken over slice by slice.
  store.dispatch({ type: 'count' });
  vi.advanceTimersToNextTimer();
  expect(browser.local.writes).toEqual([]);

  browser.local.before.delete('get');
  read.resolve();
  await vi.waitFor(() => expect(browser.local.writes.length).toBeGreaterThan(0));
  expect(written()[0]).toEqual([1, 1]);
  await vi.runAllTimersAsync();
  expect(written()).toEqual([
    [1, 1],
    [2, 2],
  ]);
});
