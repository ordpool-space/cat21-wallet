import type { BitcoinNetworkModes } from '@leather.io/models';

/** A coin a transaction spends, its output script and amount as the PSBT gives them. */
export interface SpentCoin {
  outpoint: string;
  txid: string;
  vout: number;
  script: Uint8Array;
  amount: bigint;
}

/** An input of a request that the wallet signs, with the coin it spends. */
export interface SigningTarget extends SpentCoin {
  /** The input's position in the transaction. */
  position: number;
  /** Which of the account's two 0/0 keys the input's scripts contain. */
  key: 'segwit' | 'taproot';
}

/** What a request has the wallet sign, read from the PSBT alone. */
export interface PsbtSigningPlan {
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  targets: SigningTarget[];
  /** Why the request cannot be signed as it stands, or `null`. */
  refusal: string | null;
}

/** What the named network's bitcoin API says about a coin a request spends. */
export type CoinOnNetwork =
  | { state: 'found' }
  | { state: 'not-found' }
  | { state: 'read-failed'; reason: string }
  | { state: 'mismatch'; reason: string };

/** The network a request is for: its name, its address form and its bitcoin API. */
export interface SigningNetwork {
  name: string;
  mode: BitcoinNetworkModes;
  bitcoinUrl: string;
}

/** A coin the person approved in the dialog, with what the dialog said about it. */
export interface ApprovedCoin {
  outpoint: string;
  shown: CoinOnNetwork['state'];
}
