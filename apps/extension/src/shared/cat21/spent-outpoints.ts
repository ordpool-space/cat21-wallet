import { hex } from '@scure/base';
import { RawOldTx, RawTx } from '@scure/btc-signer/script';
import { sha256x2 } from '@scure/btc-signer/utils';

import {
  type NetworkConfiguration,
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

/** Whether a broadcast clearly went out, or may have: also while its answer is not in yet. */
export type SpendOutcome = 'sent' | 'unclear';

/**
 * How a coin is held, worst first. `soon-free` is an `unclear` one the network has said
 * once to be unspent, so its next answer, a minute later, frees it.
 */
const HELD_AS = ['sent', 'unclear', 'soon-free'] as const;
export type HeldAs = (typeof HELD_AS)[number];

export function isHeldAs(value: unknown): value is HeldAs {
  return HELD_AS.some(one => one === value);
}

export function worstOf(held: readonly HeldAs[]): HeldAs | null {
  return HELD_AS.find(one => held.includes(one)) ?? null;
}

/**
 * What this wallet and the network know about the coins a site wants signed, worst first:
 * spent by another transaction, in a block or not, signed before for one that is not known to be out, the same with a
 * coin the network has freed again (`freed`), or none of these.
 */
export const COIN_STANDINGS = [
  'spent-in-block',
  'spent',
  'signed-before',
  'freed',
  'free',
] as const;
export type CoinStanding = (typeof COIN_STANDINGS)[number];

/** The coins a site wants signed. */
export interface StandingQuestion {
  outpoints: string[];
  /** The transaction that is to spend them; null when its id is not known yet. */
  txid: string | null;
  /** The network the request is for, one of the stored ones. */
  networkId: string;
}

export interface StandingAnswer {
  /** The worst of what is known about the coins. */
  standing: CoinStanding;
  /** The coins nobody could tell about: one of them may be spent. */
  unchecked: string[];
}

/** The coins a transaction spends, and its own id. */
export interface TransactionSpend {
  txid: string;
  outpoints: string[];
}

/** The network a transaction was sent on, under the id the person has it, and its server then. */
export interface SentOn {
  networkId: string;
  bitcoinUrl: string;
}

export function isSentOn(value: unknown): value is SentOn {
  return (
    typeof value === 'object' &&
    value !== null &&
    'networkId' in value &&
    typeof value.networkId === 'string' &&
    'bitcoinUrl' in value &&
    typeof value.bitcoinUrl === 'string'
  );
}

/** Both lists, each network with its server once. */
export function withSentOn(before: readonly SentOn[], next: SentOn): SentOn[] {
  const others = before.filter(
    ({ networkId, bitcoinUrl }) => networkId !== next.networkId || bitcoinUrl !== next.bitcoinUrl
  );
  return [...others, { networkId: next.networkId, bitcoinUrl: next.bitcoinUrl }];
}

/**
 * One try to broadcast a transaction. The id tells it from another try with the
 * same coins, whose note a refusal of this one must not take away; the txid
 * tells the same transaction sent again from another one.
 */
export interface SpendAttempt extends TransactionSpend {
  id: string;
  /** Which chain it is of (`fixedNetworkIdOf`). */
  network: NetworkIds;
  sentOn: SentOn;
  /** The account it was signed with, `<fingerprint>:<accountIndex>`. */
  accountId: string;
}

const TXID = /^[0-9a-f]{64}$/u;
/** `<txid>:<vout>`, the txid in lower-case hex. */
const OUTPOINT = /^[0-9a-f]{64}:(0|[1-9]\d{0,9})$/u;

export function isTxid(value: unknown): value is string {
  return typeof value === 'string' && TXID.test(value);
}

export function isOutpoint(value: unknown): value is string {
  return typeof value === 'string' && OUTPOINT.test(value);
}

/** The id and the inputs of a raw transaction; throws on bytes that are no transaction. */
export function spendOf(rawHex: string): TransactionSpend {
  const tx = RawTx.decode(hex.decode(rawHex));
  return {
    // The txid leaves the witnesses out and is written in reverse byte order.
    txid: hex.encode(sha256x2(RawOldTx.encode(tx)).reverse()),
    outpoints: tx.inputs.map(({ txid, index }) => `${hex.encode(txid)}:${index}`),
  };
}

/** One output: the script it pays, as hex, and the amount. */
export interface Payout {
  script: string;
  sats: number;
}

/** The outputs of a raw transaction; throws on bytes that are no transaction. */
export function payoutsOf(rawHex: string): Payout[] {
  return RawTx.decode(hex.decode(rawHex)).outputs.map(({ script, amount }) => ({
    script: hex.encode(script),
    sats: Number(amount),
  }));
}

/** The lock time of a raw transaction; throws on bytes that are no transaction. */
export function lockTimeOf(rawHex: string): number {
  return RawTx.decode(hex.decode(rawHex)).lockTime;
}

export function isFixedNetworkId(value: unknown): value is NetworkIds {
  return typeof value === 'string' && Object.hasOwn(defaultNetworksKeyedById, value);
}

/**
 * The built-in network a coin belongs to. A network the person added counts as the
 * built-in one with the same coins, so what is known of a coin or a payment counts on
 * both. Which server is asked about it is another matter (`SentOn`).
 */
export function fixedNetworkIdOf({ id, chain }: NetworkConfiguration): NetworkIds {
  if (isFixedNetworkId(id)) return id;
  const { bitcoinNetwork } = chain.bitcoin;
  switch (bitcoinNetwork) {
    case 'mainnet':
      return NetworkIds.mainnet;
    case 'testnet3':
      return NetworkIds.testnet;
    case 'testnet4':
      return NetworkIds.testnet4;
    case 'signet':
      return NetworkIds.signet;
    case 'regtest':
      return NetworkIds.regtest;
    default: {
      const exhaustive: never = bitcoinNetwork;
      return exhaustive;
    }
  }
}
