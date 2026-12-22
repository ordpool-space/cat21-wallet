import type { BitcoinNetworkModes } from '@leather.io/models';

/** A coin a transaction spends, its output script and amount as the PSBT gives them. */
export interface SpentCoin {
  outpoint: string;
  txid: string;
  vout: number;
  script: Uint8Array;
  amount: bigint;
  /** The PSBT carries the whole parent transaction, and its hash is the txid. */
  isProven: boolean;
}

/** An input of a request that the wallet signs, with the coin it spends. */
export interface SigningTarget extends SpentCoin {
  /** The input's position in the transaction. */
  position: number;
  /** Which of the account's two 0/0 keys the input's scripts contain. */
  key: 'segwit' | 'taproot';
}

/** What a request spends and has the wallet sign, read from the PSBT alone. */
export interface PsbtSigningPlan {
  /** The coin of every input, whoever signs it; empty when one cannot be read. */
  coins: SpentCoin[];
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  targets: SigningTarget[];
  /** Why the request cannot be signed as it stands, or `null`. */
  refusal: string | null;
}

/** What the named network's bitcoin API says about a coin a request spends. */
export type CoinOnNetwork =
  | { state: 'found'; script: Uint8Array; value: bigint }
  | { state: 'not-found' }
  | { state: 'read-failed'; reason: string }
  | { state: 'mismatch'; reason: string };

/**
 * One input of a request with the coin as the network answered it, not as the
 * PSBT gives it: its script and value, or `unknown` for a coin the network does
 * not know.
 */
export interface InputOnNetwork {
  /** The input's position in the transaction. */
  index: number;
  outpoint: string;
  coin: { script: Uint8Array; value: bigint } | 'unknown';
}

/** The network a request is for: its name, its address form and its bitcoin API. */
export interface SigningNetwork {
  name: string;
  mode: BitcoinNetworkModes;
  bitcoinUrl: string;
}

/** A coin of the request on screen, with what the network said about it. */
export interface ApprovedCoin {
  outpoint: string;
  shown: CoinOnNetwork['state'];
}

/** What the person approved with Confirm, while their dialog is open. */
export interface RequestApproval {
  coins: ApprovedCoin[];
  isOpen(): boolean;
}
