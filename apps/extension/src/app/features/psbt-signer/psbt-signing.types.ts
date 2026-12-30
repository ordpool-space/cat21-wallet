import type { BitcoinNetworkModes } from '@leather.io/models';

import type { StandingAnswer } from '@shared/cat21/spent-outpoints';

import type { InputForm } from './input-form';
import type { ParentTransaction } from './parent-transaction';
import type { ScopedInput } from './signature-scope';
import type { SignedAmounts } from './signed-amounts';
import type { CoinContents, WhatCanChange } from './what-can-change';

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
export interface SigningTarget extends SpentCoin, ScopedInput {
  /** Which of the account's two 0/0 keys the input's scripts contain. */
  key: 'segwit' | 'taproot';
  /** The sighash type the request names for the input, or `undefined` for the default one. */
  sighashType: number | undefined;
  spentBy: InputForm['spentBy'];
}

/** An input the dialog showed as signed: its coin, the amount and the kind of signature. */
type ShownInput = Pick<SigningTarget, 'position' | 'outpoint' | 'amount' | 'sighashType'>;

/** A coin at the position of the input that spends it. */
export interface CoinAtInput {
  position: number;
  outpoint: string;
}

/** What a request spends and has the wallet sign, read from the PSBT alone. */
export interface PsbtSigningPlan {
  /** The coin of every input, whoever signs it; empty when one cannot be read. */
  coins: SpentCoin[];
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  /** Positions of the coins our key signs for that others can spend too, signed here or not. */
  ownRules: number[];
  /**
   * Positions the request asks for that are final or carry a signature of ours. Nothing is
   * signed there, and what is there says nothing about what others can change.
   */
  signedBefore: number[];
  /** The inputs the wallet signs. */
  targets: SigningTarget[];
  /**
   * Every signature of ours in the request, made here or carried, is a new one that commits to
   * script and amount of all inputs, so that it is invalid when the request describes a coin
   * wrongly.
   */
  areCoinsFixed: boolean;
  /** Why the request cannot be signed as it stands, or `null`. */
  refusal: string | null;
}

/** What the named network's bitcoin API says about a coin a request spends. */
export type CoinOnNetwork =
  | { state: 'found'; script: Uint8Array; value: bigint; parent: ParentTransaction }
  | { state: 'not-found' }
  | { state: 'read-failed'; reason: string }
  | { state: 'mismatch'; reason: string };

/**
 * One input of a request with the coin as the network answered it, not as the
 * PSBT gives it: its script and value, `unknown` for a coin the network does not
 * know, or `not-checked` for one it gave no usable answer for.
 */
export interface InputOnNetwork {
  /** The input's position in the transaction. */
  index: number;
  outpoint: string;
  coin: { script: Uint8Array; value: bigint } | 'unknown' | 'not-checked';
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
  /** `mismatch` when the network contradicted the request after Confirm. */
  shown: CoinOnNetwork['state'];
}

/** The wallet's own addresses, as far as it knows them without asking the network. */
export interface WalletAddresses {
  /** Every address of every account. A coin there is ours, whoever signs it. */
  own: ReadonlySet<string>;
  /** The first payment and ordinals key of every account: scripts that name one are looked for. */
  keys: readonly Uint8Array[];
  /** The two addresses of the account in use: only what is paid there comes back to the person. */
  home: readonly string[];
}

/** What the dialog says a coin carries, at the input that spends it. */
export interface ShownContent extends CoinAtInput {
  carries: CoinContents;
}

/** A fee that rests on a coin the network does not know, or gave no usable answer for. */
export interface UnknownFee {
  why: 'coin-unknown' | 'coin-not-checked';
  /** The fee by the amounts of the request, or `null` where it can be another one in the end. */
  named: bigint | null;
  /**
   * Names the box for this very request, reason and coins; anything else has another one. `null`
   * where none is needed: the request names the fee, and every coin of ours is known.
   */
  token: string | null;
}

/**
 * What a fee is compared with in words: how many times the fastest present rate
 * it is, that one is being read, or that none could be. `size-not-checked`: the
 * fee is very high only when the transaction can be smaller than the request states.
 * `other-is-high`: a lower fee others can make of the request is very high, and this
 * is the highest one. `outputs-open`: it is not the fee of the request but what
 * others can make of it.
 */
export type HighFeeComparison =
  | number
  | 'reading'
  | 'no-rate'
  | 'size-not-checked'
  | 'other-is-high'
  | 'outputs-open';

/** What the dialog says about a very high fee, except for its price in fiat. */
export interface HighFeeSentence {
  fee: bigint;
  /** Only the request says how high the fee is. */
  isNamed: boolean;
  comparison: HighFeeComparison;
}

/**
 * A fee far above what the transaction needs, as high as our signatures allow: the
 * sentence about it, and the box for this very sentence and request.
 */
export interface HighFee extends HighFeeSentence {
  token: string;
}

/** The rate of a fast confirmation. */
export interface FastestRate {
  satsPerVbyte: number;
  /** Otherwise it is the last one known, and too old to be called the present one. */
  isPresent: boolean;
}

/** What the dialog put on screen: the very values its parts were given. */
export interface ShownRequest {
  inputs: ShownInput[];
  contents: ShownContent[];
  amounts: SignedAmounts;
  change: WhatCanChange;
  /** `null` when the fee is known. */
  unknownFee: UnknownFee | null;
  /** `null` when the fee is not very high, or can be another one because it is not checked. */
  highFee: HighFee | null;
  /** The rate the fee was compared with, or `null` without one. */
  fastestRate: FastestRate | null;
  /** The tokens of the boxes that were ticked. */
  ticked: string[];
}

/** The time between Confirm and the signature for a request whose fee could not be checked. */
export interface SigningWait {
  /** Ends every read before the signature: at the one limit they share, or with Cancel. */
  signal: AbortSignal;
  /** The signature is made next, so nothing can be cancelled any more. */
  over(): void;
}

/** What the person approved with Confirm, while their dialog is open. */
export interface RequestApproval {
  coins: ApprovedCoin[];
  /** What the dialog said about other transactions over the coins, as far as the person agreed. */
  standing: StandingAnswer;
  /** What the dialog showed; the signer hands out no other signature. */
  shown: ShownRequest;
  isOpen(): boolean;
  /** Only for a fee that could not be checked; without it each read has a limit of its own. */
  wait?: SigningWait;
}
