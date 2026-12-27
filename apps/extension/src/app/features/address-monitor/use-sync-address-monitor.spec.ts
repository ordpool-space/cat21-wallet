// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InternalMethods } from '@shared/message-types';

import { useSyncAddressMonitor } from './use-sync-address-monitor';

const { params, sendMessage, settings } = vi.hoisted(() => ({
  params: new URLSearchParams(),
  sendMessage: vi.fn(),
  settings: { isNotificationsEnabled: true },
}));
vi.mock('@app/common/initial-search-params', () => ({ initialSearchParams: params }));
vi.mock('@shared/messages', () => ({ sendMessage }));
vi.mock('@shared/storage/wallet-of-window', () => ({ ownWalletId: () => 'aabbccdd' }));
vi.mock('@app/store/settings/settings.selectors', () => ({
  useIsNotificationsEnabled: () => settings.isNotificationsEnabled,
}));
const addresses = [
  { accountIndex: 0, address: 'of the first account' },
  { accountIndex: 1, address: 'of the second account' },
];
vi.mock('@app/features/address-monitor/use-monitorable-addresses', () => ({
  useMonitorableAddresses: () => addresses,
}));

/** The lists of addresses the monitor was told, in order. */
function heard() {
  return sendMessage.mock.calls.map(([{ method, payload }]) => {
    expect({ method, walletId: payload.walletId }).toEqual({
      method: InternalMethods.AddressMonitorUpdated,
      walletId: 'aabbccdd',
    });
    return payload.addresses;
  });
}

beforeEach(() => {
  for (const name of [...params.keys()]) params.delete(name);
  sendMessage.mockReset();
  settings.isNotificationsEnabled = true;
});
afterEach(cleanup);

describe('what the address monitor hears', () => {
  it('is every address of the wallet from a page of its own', () => {
    renderHook(() => useSyncAddressMonitor());
    expect(heard()).toEqual([addresses]);
  });

  it.each([
    ['a site', { tabId: '7', origin: 'https://site.example', network: 'testnet4' }],
    ['a site, with the key of its request', { requestKey: 'key', network: 'testnet4' }],
    ['an agent', { cat21RequestId: 'request' }],
  ])('is nothing from the window of %s', (_, search: Record<string, string>) => {
    for (const [name, value] of Object.entries(search)) params.set(name, value);
    renderHook(() => useSyncAddressMonitor());
    expect(heard()).toEqual([]);
  });

  it('is only the empty list from a request window in which notifications are turned off', () => {
    params.set('tabId', '7');
    const { rerender } = renderHook(() => useSyncAddressMonitor());
    expect(heard()).toEqual([]);
    settings.isNotificationsEnabled = false;
    rerender();
    expect(heard()).toEqual([[]]);
    settings.isNotificationsEnabled = true;
    rerender();
    expect(heard()).toEqual([[]]);
  });
});
