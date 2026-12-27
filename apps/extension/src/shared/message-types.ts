import {
  FinishedTxPayload,
  PsbtData,
  SignatureData,
  SponsoredFinishedTxPayload,
} from '@stacks/connect-jwt';

export const MESSAGE_SOURCE = 'stacks-wallet';

export const CONTENT_SCRIPT_PORT = 'content-script';

export enum ExternalMethods {
  transactionRequest = 'hiroWalletTransactionRequest',
  transactionResponse = 'hiroWalletTransactionResponse',
  authenticationRequest = 'hiroWalletAuthenticationRequest',
  authenticationResponse = 'hiroWalletAuthenticationResponse',
  signatureRequest = 'hiroWalletSignatureRequest',
  signatureResponse = 'hiroWalletSignatureResponse',
  structuredDataSignatureRequest = 'hiroWalletStructuredDataSignatureRequest',
  psbtRequest = 'hiroWalletPsbtRequest',
  psbtResponse = 'hiroWalletPsbtResponse',
}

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

export type ExtensionMethods = ExternalMethods | InternalMethods;

interface BaseMessage {
  source: typeof MESSAGE_SOURCE;
  method: ExtensionMethods;
}

/**
 * Content Script <-> Background Script
 */
export interface Message<Methods extends ExtensionMethods, Payload = undefined>
  extends BaseMessage {
  method: Methods;
  payload: Payload;
}

type AuthenticationRequestMessage = Message<ExternalMethods.authenticationRequest, string>;

type AuthenticationResponseMessage = Message<
  ExternalMethods.authenticationResponse,
  {
    authenticationRequest: string;
    authenticationResponse: string;
  }
>;

type SignatureRequestMessage = Message<ExternalMethods.signatureRequest, string>;

type SignatureResponseMessage = Message<
  ExternalMethods.signatureResponse,
  {
    signatureRequest: string;
    signatureResponse: SignatureData | string;
  }
>;

type StructuredDataSignatureRequestMessage = Message<
  ExternalMethods.structuredDataSignatureRequest,
  string
>;

type PsbtRequestMessage = Message<ExternalMethods.psbtRequest, string>;

type PsbtResponseMessage = Message<
  ExternalMethods.psbtResponse,
  {
    psbtRequest: string;
    psbtResponse: PsbtData | string;
  }
>;

type TransactionRequestMessage = Message<ExternalMethods.transactionRequest, string>;

export type TxResult = SponsoredFinishedTxPayload | FinishedTxPayload;

export type TransactionResponseMessage = Message<
  ExternalMethods.transactionResponse,
  {
    transactionRequest: string;
    transactionResponse: TxResult | string;
  }
>;

export type LegacyMessageFromContentScript =
  | AuthenticationRequestMessage
  | TransactionRequestMessage
  | SignatureRequestMessage
  | StructuredDataSignatureRequestMessage
  | PsbtRequestMessage;

export type LegacyMessageToContentScript =
  | AuthenticationResponseMessage
  | TransactionResponseMessage
  | SignatureResponseMessage
  | PsbtResponseMessage;
