/**
 * Pure network/operation mappings used by `useCat21RpcDeps`, lifted out of the
 * hook so they are unit-testable without the React/Redux/inversify harness the
 * hook needs. The hook keeps the IO wiring; these keep the translation rules.
 */
import {
  type AgentActionKind,
  type CoreFundingUtxo,
  type OutpointClassification,
  type UtxoClassification,
  assetDetailOfClassification,
  broadcastVia,
} from 'ordpool-sdk/core';

import type { OwnedUtxo } from '@leather.io/models';

/** Whether the scan found anything, the test the SDK's `UtxoContentScanner` applies. */
function detectedSomething(c: OutpointClassification): boolean {
  return (
    c.inscriptionIds.length > 0 || c.runes !== null || c.catIds.length > 0 || c.rareSat !== null
  );
}

/**
 * Map an ord `classifyOutpoint` result to the funding guard's verdict, by the
 * rule of the SDK's `UtxoContentScanner`. This is the decision that keeps an
 * asset-bearing coin out of the auto-fundable pool, lifted out of the hook so
 * the reject branch is unit-testable without a chain:
 *
 *   - nothing found and not clean -> THROW. ord answers 200 with empty fields
 *     both for an output it carries no assets on AND for one it has not
 *     indexed yet (a lagging / restarting / reorged ord, or an ord without a
 *     rune or inscription index: `runes: null`), and a skipped rare-sat check
 *     is an unknown rarity, so the content is unknown, never clean. Rejecting
 *     routes the coin to the core's not-auto-spendable bucket (fail-closed).
 *   - clean -> 'clean'.
 *   - something found -> 'has-assets'. When the indexes had not caught up or
 *     the rare-sat check was skipped, the detail is marked `incomplete`: what
 *     was found is named, the rest of the coin is unknown, so the coin is
 *     never "named" and never auto-spent.
 *
 * Returns the OBJECT form of `UtxoClassification` (`{ verdict, assets }`), not a
 * bare string, so the named assets ride through the core onto the funding
 * recommendation and the confirmation notice can say WHICH inscription / rune /
 * cat / rare sat is on the coin, not merely that assets are present. The detail
 * is the SDK's own projection (`assetDetailOfClassification`), the one the
 * sites' scanner uses: rune names in ord's spelling with their balances, the
 * cats with the numbers the SDK looked up, the sat the cats sit on.
 */
export function classifyOutpointVerdict(
  outpoint: string,
  classification: OutpointClassification
): UtxoClassification {
  if (!detectedSomething(classification)) {
    if (!classification.indexed) {
      throw new Error(`ord has not indexed ${outpoint}; cannot classify funding coin`);
    }
    if (!classification.clean) {
      throw new Error(`the rare-sat check did not cover ${outpoint}, so its rarity is unknown`);
    }
  }
  const assets = assetDetailOfClassification(classification);
  return { verdict: classification.clean ? 'clean' : 'has-assets', assets };
}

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
 * The payment coins a cat action funds from: `available` plus `protected`
 * (on mainnet the coins cat21-ord names as cat-bearing, or could not probe),
 * so the SDK's funding scan (`recommendFunding`) sees a cat coin and names it
 * instead of the coin missing from the list. The core auto-selects only a
 * clean coin. A protected coin that a pending transaction already spends
 * (`outbound`) or that is below the dust threshold stays out, as it does from
 * `available`.
 */
export function catFundingCoins(totals: FundingCoinTotals): CoreFundingUtxo[] {
  const held = new Set([...totals.outbound, ...totals.dust].map(u => `${u.txid}:${u.vout}`));
  const extra = totals.protected.filter(u => !held.has(`${u.txid}:${u.vout}`));
  return [...totals.available, ...extra].map(u => ({ txid: u.txid, vout: u.vout, value: u.value }));
}
