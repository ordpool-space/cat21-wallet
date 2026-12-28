/**
 * Inpage Script (LeatherProvider) <-> Content Script
 */
export enum DomEventName {
  /* HACK -- Cat21: a request channel of its own. Leather's inpage script fires
     this DOM event and its content script listens on it; with both wallets
     installed, a page's request would reach both, and a request approved in
     each would be carried out twice. Upstream:
  request = 'request',
  */
  request = 'cat21WalletRequest',
}
