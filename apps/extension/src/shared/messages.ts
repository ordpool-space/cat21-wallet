import type { AccountId } from '@leather.io/models';

import { ExtensionMethods, InternalMethods, Message } from '@shared/message-types';

import type { MonitoredAddress } from '@background/monitors/address-monitor';

/**
 * Popup <-> Background Script
 */
type BackgroundMessage<Msg extends ExtensionMethods, Payload = undefined> = Omit<
  Message<Msg, Payload>,
  'source'
>;

type OriginatingTabClosed = BackgroundMessage<
  InternalMethods.OriginatingTabClosed,
  { tabId: number }
>;

type AccountChanged = BackgroundMessage<InternalMethods.AccountChanged, AccountId>;

type AddressMonitorUpdated = BackgroundMessage<
  InternalMethods.AddressMonitorUpdated,
  /* HACK -- Cat21: with the wallet they belong to. Upstream:
  { addresses: MonitoredAddress[] }
  */
  { addresses: MonitoredAddress[]; walletId: string | null }
>;

/** HACK -- Cat21: names the wallet the window was opened with. */
type RemoveWallet = BackgroundMessage<InternalMethods.RemoveWallet, { walletId: string | null }>;
/** HACK -- Cat21: from a window that could not open the stored wallet, so it names none. */
type RemoveDamagedWallet = BackgroundMessage<InternalMethods.RemoveDamagedWallet>;
type EndWalletUse = BackgroundMessage<InternalMethods.EndWalletUse, { walletId: string | null }>;

/** HACK -- Cat21: what the service worker answers to the three. */
export type EndWalletAnswer = { result: 'done' } | { result: 'refused'; refusal: string };

export type BackgroundMessages =
  | OriginatingTabClosed
  | AccountChanged
  | AddressMonitorUpdated
  | RemoveWallet
  | RemoveDamagedWallet
  | EndWalletUse;

export function sendMessage(message: BackgroundMessages) {
  return chrome.runtime.sendMessage(message);
}
