/**
 * Inpage Script (LeatherProvider) <-> Content Script
 */
export enum DomEventName {
  /* HACK -- Cat21: request channels of its own. Leather's inpage script fires
     these DOM events and its content script listens on them; with both
     wallets installed, a page's request would reach both, and a request
     approved in each would be carried out twice. The values must match
     `packages/provider/src/legacy-requests.ts`. Upstream:
  request = 'request',
  authenticationRequest = 'hiroWalletStacksAuthenticationRequest',
  signatureRequest = 'hiroWalletSignatureRequest',
  structuredDataSignatureRequest = 'hiroWalletStructuredDataSignatureRequest',
  transactionRequest = 'hiroWalletStacksTransactionRequest',
  psbtRequest = 'hiroWalletPsbtRequest',
  */
  request = 'cat21WalletRequest',
  authenticationRequest = 'cat21WalletStacksAuthenticationRequest',
  signatureRequest = 'cat21WalletSignatureRequest',
  structuredDataSignatureRequest = 'cat21WalletStructuredDataSignatureRequest',
  transactionRequest = 'cat21WalletStacksTransactionRequest',
  psbtRequest = 'cat21WalletPsbtRequest',
}

interface AuthenticationRequestEventDetails {
  authenticationRequest: string;
}

export type AuthenticationRequestEvent = CustomEvent<AuthenticationRequestEventDetails>;

interface SignatureRequestEventDetails {
  signatureRequest: string;
}

export type SignatureRequestEvent = CustomEvent<SignatureRequestEventDetails>;

interface TransactionRequestEventDetails {
  transactionRequest: string;
}

export type TransactionRequestEvent = CustomEvent<TransactionRequestEventDetails>;

interface PsbtRequestEventDetails {
  psbtRequest: string;
}

export type PsbtRequestEvent = CustomEvent<PsbtRequestEventDetails>;
