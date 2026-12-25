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
  { addresses: MonitoredAddress[] }
>;

/** HACK -- Cat21: names the wallet the window shows. */
type RemoveWallet = BackgroundMessage<InternalMethods.RemoveWallet, { walletId: string | null }>;

/** HACK -- Cat21: what the service worker answers to it. */
export type EndWalletAnswer = { result: 'done' } | { result: 'refused'; refusal: string };

export type BackgroundMessages =
  | OriginatingTabClosed
  | AccountChanged
  | AddressMonitorUpdated
  | RemoveWallet;

export function sendMessage(message: BackgroundMessages) {
  return chrome.runtime.sendMessage(message);
}
