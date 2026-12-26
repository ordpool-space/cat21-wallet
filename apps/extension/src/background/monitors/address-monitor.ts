// HACK -- Cat21: see syncAddressMonitor.
import { whileWalletIs } from '@shared/storage/wallet-of-window';

import { createBitcoinTransactionMonitor } from './address-monitors/bitcoin-transaction-monitor';

export interface MonitoredAddress {
  chain: 'bitcoin' | 'stacks';
  accountIndex: number;
  isCurrent: boolean;
  address: string;
  /** HACK -- Cat21: the active network's Bitcoin API; the monitor tracks the address on its WebSocket. */
  bitcoinUrl: string;
}

export interface AddressMonitor {
  syncAddresses(addresses: MonitoredAddress[]): void;
}

const monitors: AddressMonitor[] = [];

export async function initAddressMonitor() {
  const addresses = await readMonitoredAddressStore();
  monitors.push(createBitcoinTransactionMonitor(addresses));
}

/* HACK -- Cat21: only the addresses of the stored wallet. Upstream:
export async function syncAddressMonitor(addresses: MonitoredAddress[]) {
  await writeMonitoredAddressStore(addresses);
  monitors.forEach(monitor => monitor.syncAddresses(addresses));
}
*/
export async function syncAddressMonitor(addresses: MonitoredAddress[], walletId: string | null) {
  await whileWalletIs(walletId, async () => {
    await writeMonitoredAddressStore(addresses);
    monitors.forEach(monitor => monitor.syncAddresses(addresses));
  });
}

/** HACK -- Cat21: the wallet is gone, and its stored addresses with it. */
export function forgetMonitoredAddresses() {
  monitors.forEach(monitor => monitor.syncAddresses([]));
}

const ADDRESS_MONITOR_STORE = 'addressMonitorStore';

async function readMonitoredAddressStore() {
  const result = await chrome.storage.local.get(ADDRESS_MONITOR_STORE);
  const addresses = result[ADDRESS_MONITOR_STORE] || [];
  return addresses;
}

async function writeMonitoredAddressStore(addresses: MonitoredAddress[]) {
  await chrome.storage.local.set({
    [ADDRESS_MONITOR_STORE]: addresses,
  });
}
