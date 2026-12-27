import type { AccountId } from '@leather.io/models';

// HACK -- Cat21: see ConnectSite.
import type { ConnectedSite } from '@shared/connected-sites';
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

/** HACK -- Cat21: from a window of the wallet `walletId` names. */
type ConnectSite = BackgroundMessage<
  InternalMethods.ConnectSite,
  { walletId: string | null; site: Omit<ConnectedSite, 'lastConnected'> }
>;
type DisconnectSite = BackgroundMessage<
  InternalMethods.DisconnectSite,
  { walletId: string | null; origin: string }
>;

/** HACK -- Cat21: what the service worker answers to the five. */
export type WorkerAnswer = { result: 'done' } | { result: 'refused'; refusal: string };

export type BackgroundMessages =
  | OriginatingTabClosed
  | AccountChanged
  | AddressMonitorUpdated
  | RemoveWallet
  | RemoveDamagedWallet
  | EndWalletUse
  | ConnectSite
  | DisconnectSite;

export function sendMessage(message: BackgroundMessages) {
  return chrome.runtime.sendMessage(message);
}
