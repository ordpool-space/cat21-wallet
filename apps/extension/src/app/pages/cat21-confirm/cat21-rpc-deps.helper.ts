/**
 * Pure network/operation mappings used by `useCat21RpcDeps`, lifted out of the
 * hook so they are unit-testable without the React/Redux/inversify harness the
 * hook needs. The hook keeps the IO wiring; these keep the translation rules.
 */
import { type AgentActionKind, type CoreFundingUtxo, broadcastVia } from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';
import { type UtxoTotals, coinSats, paysSameScript } from '@leather.io/services';

import type { CoinAddresses } from '@shared/cat21/coin-addresses';

/**
 * Map the wallet's bitcoin network mode to the coarse label the cat pipeline
 * uses. Production is 'mainnet'; the E2E chain-truth harness drives 'regtest'
 * against a local regtest chain. Any other mode is 'testnet'.
 */
export function toNetworkLabel(mode: string): 'mainnet' | 'testnet' | 'regtest' {
  if (mode === 'mainnet') return 'mainnet';
  if (mode === 'regtest') return 'regtest';
  return 'testnet';
}

/**
 * Map the wallet's network label to the orderbook bid DTO's network enum.
 * Production is 'mainnet'; the E2E chain-truth suite drives 'regtest'. Any other
 * non-mainnet label collapses to 'testnet3'.
 */
export function toBidNetwork(net: string): 'mainnet' | 'testnet3' | 'regtest' {
  if (net === 'mainnet') return 'mainnet';
  if (net === 'regtest') return 'regtest';
  return 'testnet3';
}

type SdkGateOperationKind = 'mint' | 'transfer' | 'create_ask' | 'accept_bid';

/**
 * Translate the agent-policy's `cat21_*` operation kinds to the bare names the
 * SDK structural gate's `Cat21OperationGateConfig.allowedOperations` uses
 * (`'mint' | 'transfer' | 'create_ask' | 'accept_bid'`). The two layers of
 * the SDK chose different conventions; this is the single seam where the prefix
 * is stripped.
 *
 * Returns `undefined` (not an empty array) when the source field is missing OR
 * empty so `gateConfig` can spread-conditionally and omit the
 * `allowedOperations` key entirely (the SDK treats unset and empty array as
 * equivalently permissive, but omitting reads cleaner).
 */
export function stripCat21Prefix(
  source: readonly AgentActionKind[] | undefined
): readonly SdkGateOperationKind[] | undefined {
  if (!source || source.length === 0) return undefined;
  return source.map(k => k.slice('cat21_'.length) as SdkGateOperationKind);
}

/**
 * The CAT-21 broadcast port's sender: ordpool-sdk's `broadcastVia` over `post`
 * (the bitcoin API's POST /tx). A busy API comes back as
 * `BroadcastNotSentError` (nothing sent, when to send again), an answer or a
 * failed request the node may have taken as `BroadcastOutcomeUnknownError`;
 * the service turns them into `broadcastNotSent` facts and `result-unknown`.
 * It is sent once, never again on its own. Every CAT-21 transaction goes this
 * way; one the node refuses as non-standard comes back as an error.
 */
export function broadcastViaBitcoinApi(post: (rawHex: string) => Promise<Response>) {
  const send = broadcastVia(post);
  return async (rawHex: string) => ({ txid: await send(rawHex), channel: 'mempool' as const });
}

interface FundingCoinTotals {
  available: readonly OwnedUtxo[];
  protected: readonly OwnedUtxo[];
  outbound: readonly OwnedUtxo[];
  dust: readonly OwnedUtxo[];
}

/**
 * The payment coins a cat action funds from, at `paymentAddress` alone: the
 * SDK builds every funding input for that address's key and the signer holds
 * no other, while the account's scan also finds coins at its other addresses.
 * They are `available` plus `protected`
 * (on mainnet the coins cat21-ord names as cat-bearing, or could not probe),
 * so the SDK's funding scan (`recommendFunding`) sees a cat coin and names it
 * instead of the coin missing from the list. The core auto-selects only a
 * clean coin. A protected coin that a pending transaction already spends
 * (`outbound`) or that is below the dust threshold stays out, as it does from
 * `available`.
 */
export function catFundingCoins(
  totals: FundingCoinTotals,
  paymentAddress: string
): CoreFundingUtxo[] {
  const held = new Set([...totals.outbound, ...totals.dust].map(u => `${u.txid}:${u.vout}`));
  const extra = totals.protected.filter(u => !held.has(`${u.txid}:${u.vout}`));
  return [...totals.available, ...extra]
    .filter(u => paysSameScript(u.address, paymentAddress))
    .map(u => ({ txid: u.txid, vout: u.vout, value: u.value }));
}

/** One read of the account's coins, as a cat action uses it. */
export interface CatFunding {
  /** The coins the action may be paid with (`catFundingCoins`). */
  coins: CoreFundingUtxo[];
  /** The free sats at the account's other addresses, which cannot pay (`coinSats`). */
  otherAddressSats: number;
  /**
   * The address the scan found each coin at, those that cannot pay included:
   * the signer checks the coins it is asked to spend against it, whatever the
   * list above holds.
   */
  coinAddresses: CoinAddresses;
}

export function catFunding(totals: UtxoTotals, paymentAddress: string): CatFunding {
  return {
    coins: catFundingCoins(totals, paymentAddress),
    otherAddressSats: coinSats(totals, paymentAddress).otherAddressSats,
    coinAddresses: Object.fromEntries(
      [...totals.available, ...totals.protected].map(u => [`${u.txid}:${u.vout}`, u.address])
    ),
  };
}
