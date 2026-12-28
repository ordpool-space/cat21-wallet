export const MESSAGE_SOURCE = 'stacks-wallet';

export const CONTENT_SCRIPT_PORT = 'content-script';

export enum InternalMethods {
  OriginatingTabClosed = 'OriginatingTabClosed',
  AccountChanged = 'AccountChanged',
  AddressMonitorUpdated = 'AddressMonitorUpdated',
  // HACK -- Cat21: see `end-wallet.ts`.
  RemoveWallet = 'RemoveWallet',
  RemoveDamagedWallet = 'RemoveDamagedWallet',
  EndWalletUse = 'EndWalletUse',
  // HACK -- Cat21: see `connect-site.ts`.
  ConnectSite = 'ConnectSite',
  DisconnectSite = 'DisconnectSite',
}

interface BaseMessage {
  source: typeof MESSAGE_SOURCE;
  method: InternalMethods;
}

/**
 * Content Script <-> Background Script
 */
export interface Message<Methods extends InternalMethods, Payload = undefined> extends BaseMessage {
  method: Methods;
  payload: Payload;
}
