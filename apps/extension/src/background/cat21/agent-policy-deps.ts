import {
  type AgentActionContext,
  type AgentActionKind,
  type AgentPolicy,
  type AgentPolicyDecision,
  evaluateAgentPolicyCaps as sdkEvaluateAgentPolicyCaps,
} from 'ordpool-sdk/core';

import type { RootState } from '@app/store';
import {
  selectAgentPolicyForAccount,
  selectIsAgentModeEnabledForAccount,
} from '@app/store/agent-policy/agent-policy.selectors';

import { bidSpendSats, mintSpendSats } from './action-spend';
import type {
  Cat21AcceptBidIntent,
  Cat21CreateAskIntent,
  Cat21Intent,
  Cat21MintIntent,
  Cat21PlaceBidIntent,
  Cat21ResolvedActionFacts,
  Cat21TransferIntent,
} from './types';

/**
 * The slice of `Cat21RpcDeps` owned by the agent-policy Redux slice. Produces
 * the two deps that hang off the per-account policy:
 *
 *   - `agentMode.enabled`:     read from `selectIsAgentModeEnabledForAccount`
 *   - `evaluateAgentPolicy()`: translates a `Cat21Intent` into the
 *                               SDK's `AgentActionContext` and enforces the
 *                               per-account CAPS (via the SDK's
 *                               `evaluateAgentPolicyCaps`). Caps only, no
 *                               `enabled` gate: a configured cap binds BOTH
 *                               manual and autonomous flows. The resolver's
 *                               `agentMode.enabled` guard is what gates
 *                               silent-sign, not this.
 *
 * The day's spend the caps see is the spend ledger's (`spentToday`), the one
 * counter both modes book into before they sign.
 *
 * Wiring this together with the keychain / sign / broadcast deps is the
 * dispatcher-construction caller's job. This module just makes the
 * agent-policy half trivial to plug in and impossible to get out of sync with
 * the slice.
 */

// HACK -- Cat21: removed `export` (consumed by the next dispatcher-wiring slice). HARD RULE #5: restore on wire-up.
interface AgentPolicyDepsArgs {
  /**
   * Pure-function snapshot reader. The dispatcher is called outside the
   * React tree, so it can't `useSelector`. Instead it takes a function
   * that returns the current store state, typically `() => store.getState()`.
   */
  getState(): RootState;
  /** The accountId the dispatcher is acting on behalf of. */
  accountId: string;
  /**
   * The account's spend booked today in the spend ledger (the background's
   * `SpendLedger.spentToday`, read when the action starts); undefined while it
   * is not read.
   */
  spentToday(): number | undefined;
  /**
   * The signing account's own addresses (payment and ordinals), read at
   * decision time. Value sent to them does not leave the wallet, so they pass
   * a configured counterparty allowlist without being listed: a mint to the
   * account's own ordinals address is the normal case. Required, because with
   * no own addresses a self-mint under an allowlist would be denied.
   */
  getOwnAddresses(): string[];
  /** The payment address: what an action pays there comes back and is not spent. */
  getPaymentAddress(): string;
}

/**
 * Result shape returned by `makeAgentPolicyDeps`. Matches the two
 * keys in `Cat21RpcDeps` this module owns. The `evaluateAgentPolicy`
 * signature mirrors the deps' callback contract: it receives a
 * `Cat21Intent` (typed-policy gate consumes the same shape the rest
 * of the dispatcher sees) and returns a decision the mode-resolver
 * can fold into rpc-result `denied(...)` payloads.
 */
// HACK -- Cat21: removed `export` (consumed by the next dispatcher-wiring slice). HARD RULE #5: restore on wire-up.
interface AgentPolicyDeps {
  agentMode: { enabled: boolean };
  evaluateAgentPolicy(
    intent: Cat21Intent,
    resolved?: Cat21ResolvedActionFacts
  ): { allowed: true } | { allowed: false; reason: string; detail?: string };
}

/**
 * Detect which Cat21Intent variant we have via structural typing. The
 * Cat21Intent union does NOT carry a discriminator field, so we
 * introspect the shape: `priceSats` → create-ask, `bidPsbt` →
 * accept-bid, `catId` (no priceSats) → transfer, otherwise → mint.
 *
 * This intentionally lives next to the SDK translation so a future
 * intent kind drops in here with both the detection branch AND the
 * SDK kind mapping in one place.
 */
function detectIntentKind(intent: Cat21Intent): AgentActionKind {
  // `bidSats` is unique to buy, so it is checked before `catId` (buy carries it too).
  if ('bidSats' in intent) return 'cat21_place_bid';
  if ('priceSats' in intent) return 'cat21_create_ask';
  if ('bidPsbt' in intent) return 'cat21_accept_bid';
  if ('catId' in intent) return 'cat21_transfer';
  return 'cat21_mint';
}

/**
 * Translate a Cat21Intent into the SDK's `AgentActionContext`. The
 * `spendSats` derivation is conservative: we hand the SDK a value
 * that's correct-or-low so a policy that allows X never sees Y > X
 * masked by a downstream undercount. The conservative defaults:
 *
 * `counterpartyAddresses` lists every address the action sends value to; the
 * SDK checks each against a configured allowlist, and `ownAddresses` pass:
 *
 *   - mint: the recipient (postage and the fresh cat) plus the tip address
 *     when the tip pays anything.
 *   - transfer: the recipient.
 *   - create-ask (a public ask): its payment address, where every
 *     buyer's payment lands. The buyer is unknown until accept, which checks
 *     it.
 *   - buy: the seller's payment address from the intent, plus what the
 *     service resolved (`resolved.counterpartyAddresses`, the SDK's
 *     `createBidCounterparties`: the seller's payment address and the
 *     address the cat sits at).
 *   - accept-bid: only what the service resolved, the validated bid
 *     PSBT's `buyerAddresses`. Without it the list is empty and an allowlist
 *     denies, fail closed.
 * Resolved addresses are added to the intent's, never substituted, so a
 * resolved list can only widen what the allowlist checks. Every kind accepts
 * them; the service resolves them for buy and accept-bid.
 *
 * Spend amounts:
 *
 * Each is counted by `spendSats` (`action-spend.ts`), like the booking: what
 * goes to the account's own payment address comes back and is not spent.
 *
 *   - mint: `CAT21_POSTAGE_SATS + tip.value`: the fresh cat's postage
 *     plus the optional tip output. The tip is an arbitrary
 *     `{address, value}` output, so counting it here is what bounds it
 *     under the per-action and daily caps (a mint with a large tip to an
 *     arbitrary address would otherwise be uncapped).
 *   - transfer: the real outflow is the WHOLE cat UTXO value (it all moves
 *     to the recipient), which the intent does not carry. The caller
 *     resolves it and passes `resolved.spendSats`; this branch REQUIRES it
 *     and fails closed if it's absent, so the spend cap can never be
 *     undercounted by a placeholder (a low count is permissive, not
 *     conservative). The recipient is also gated by the counterparty
 *     allowlist.
 *   - create-ask: `priceSats` is what we'd receive, not spend.
 *     Used as `receivePriceSats` for the floor gate.
 *   - accept-bid: `receivePriceSats` = the seller's declared
 *     `expectedPriceSats`, checked against the floor. The inbound PSBT is
 *     separately validated to pay at least that, so the floor binds the
 *     real proceeds. No spend (the seller receives, not pays).
 *
 * `resolved.spendSats` is required by transfer, the one kind whose intent
 * names no amount: the caller supplies the resolved cat UTXO value so the
 * amount caps see the real outflow. A mint and a bid take it where the whole
 * spend is known (the confirm dialog's preview, network fee included); it can
 * only raise what the intent names, never lower it.
 */
function cat21IntentToAgentContext(
  intent: Cat21Intent,
  spentTodaySats: number,
  ownAddresses: string[],
  paymentAddress: string,
  resolved: Cat21ResolvedActionFacts = {}
): AgentActionContext {
  function withResolved(fromIntent: string[]): string[] {
    return [...new Set([...fromIntent, ...(resolved.counterpartyAddresses ?? [])])];
  }
  function atLeast(fromIntent: number): number {
    return Math.max(fromIntent, resolved.spendSats ?? 0);
  }
  const kind = detectIntentKind(intent);
  const base: AgentActionContext = {
    kind,
    spendSats: 0,
    feeRateSatPerVbyte: 0,
    spentTodaySats,
    counterpartyAddresses: [],
    ownAddresses,
  };
  switch (kind) {
    case 'cat21_mint': {
      const mintIntent = intent as Cat21MintIntent;
      return {
        ...base,
        spendSats: atLeast(mintSpendSats(mintIntent, paymentAddress, null)),
        feeRateSatPerVbyte: mintIntent.feeRate,
        // A tip of value 0 adds no output, so it pays nobody.
        counterpartyAddresses: withResolved(
          mintIntent.tip && mintIntent.tip.value > 0
            ? [mintIntent.recipient, mintIntent.tip.address]
            : [mintIntent.recipient]
        ),
      };
    }
    case 'cat21_transfer': {
      const transferIntent = intent as Cat21TransferIntent;
      if (resolved.spendSats === undefined) {
        // A transfer's real spend is the whole cat UTXO value, resolved from
        // cat21-ord, not present in the intent. The caller MUST supply it; a
        // missing override would let the spend cap see a placeholder and
        // undercount, so fail closed rather than guess.
        throw new Error(
          'cat21_transfer requires resolved.spendSats (the resolved cat UTXO value) for the cap gate'
        );
      }
      return {
        ...base,
        spendSats: resolved.spendSats,
        feeRateSatPerVbyte: transferIntent.feeRate,
        counterpartyAddresses: withResolved([transferIntent.recipient]),
      };
    }
    case 'cat21_create_ask': {
      const askIntent = intent as Cat21CreateAskIntent;
      return {
        ...base,
        receivePriceSats: askIntent.priceSats,
        counterpartyAddresses: withResolved([askIntent.paymentAddress]),
      };
    }
    case 'cat21_accept_bid': {
      // The seller RECEIVES BTC (no spend). The floor gate checks the
      // seller's declared expectedPriceSats; the inbound PSBT is separately
      // validated (validateBidPsbt) to pay at least that, so the floor
      // binds the real proceeds. The buyers are named by the validated PSBT
      // (`resolved.counterpartyAddresses`); without them the list is empty and
      // an allowlist denies.
      const acceptIntent = intent as Cat21AcceptBidIntent;
      return {
        ...base,
        receivePriceSats: acceptIntent.expectedPriceSats,
        counterpartyAddresses: withResolved([]),
      };
    }
    case 'cat21_place_bid': {
      // buy commits bidSats (+ fee) to the seller. bidSats is the
      // dominant, known term; use it as spendSats so the per-action +
      // daily caps gate on the real outflow (the signer books the exact
      // spend, fee included, before it signs). The counterparty
      // is the seller we pay, plus what the service resolved for it.
      const buyIntent = intent as Cat21PlaceBidIntent;
      return {
        ...base,
        spendSats: atLeast(bidSpendSats(buyIntent, 0, paymentAddress, null)),
        feeRateSatPerVbyte: buyIntent.feeRate,
        counterpartyAddresses: withResolved([buyIntent.sellerPaymentAddress]),
      };
    }
    default: {
      // `kind` is exhaustively typed `AgentActionKind`; this branch is
      // unreachable. The eslint `default-case` rule requires it
      // explicitly. `satisfies never` enforces the exhaustiveness: a
      // future intent kind added to `AgentActionKind` lights this up
      // at compile time.
      const exhaustive: never = kind;
      throw new Error(`cat21IntentToAgentContext: unknown kind ${String(exhaustive)}`);
    }
  }
}

/**
 * The per-account caps decision for one intent, the one function the popup's
 * deps and the background's agent calls share.
 *
 * No policy configured → no caps to enforce, so nothing to deny here. A manual
 * action proceeds to the human-confirm dialog; an AUTONOMOUS action is still
 * blocked by the mode resolver's `agentMode.enabled` guard (false when no
 * policy exists).
 *
 * Caps ONLY (no `enabled` gate): a configured cap binds BOTH manual and
 * autonomous flows, with no override. `enabled` decides silent-sign in the
 * mode resolver, never whether the caps apply, so an account that kept its
 * caps but turned agent mode off still has them enforced on a manual action.
 * Empty own addresses (an account without one of them) are dropped. The day's
 * spend is read only when a policy exists, so an account without one never
 * depends on the ledger. While it is not read, the limits that do not need it
 * still deny; an action they let pass throws, because the daily one is open.
 */
export function evaluateCat21Caps(
  account: {
    policy: AgentPolicy | undefined;
    spentToday(): number | undefined;
    ownAddresses: string[];
    paymentAddress: string;
  },
  intent: Cat21Intent,
  resolved?: Cat21ResolvedActionFacts
): { allowed: true } | { allowed: false; reason: string; detail?: string } {
  if (!account.policy) {
    return { allowed: true };
  }
  const ownAddresses = account.ownAddresses.filter(address => address.length > 0);
  const spentToday = account.spentToday();
  const context = cat21IntentToAgentContext(
    intent,
    spentToday ?? 0,
    ownAddresses,
    account.paymentAddress,
    resolved
  );
  const decision: AgentPolicyDecision = sdkEvaluateAgentPolicyCaps(account.policy, context);
  if (decision.allowed && spentToday === undefined) throw new Error('spend-ledger-not-read');
  return decision;
}

/**
 * Build the two agent-policy deps that read the slice. The
 * factory is "live": each call to `evaluateAgentPolicy` reads the
 * latest store state, so a policy change in the settings UI is picked
 * up by the next action without dispatcher reconstruction.
 *
 * If the account has no policy stored (the first-run wizard hasn't
 * been completed), there are no caps to enforce, so `evaluateAgentPolicy`
 * returns `{ allowed: true }`. That does NOT open an autonomous hole: the
 * mode resolver's `agentMode.enabled` guard is false without a policy, so
 * an autonomous request is still rejected `agent-disabled`; a manual
 * request proceeds to the human-confirm dialog.
 */
export function makeAgentPolicyDeps(args: AgentPolicyDepsArgs): AgentPolicyDeps {
  const { getState, accountId, spentToday, getOwnAddresses, getPaymentAddress } = args;

  return {
    agentMode: {
      get enabled(): boolean {
        return selectIsAgentModeEnabledForAccount(getState(), accountId);
      },
    },
    evaluateAgentPolicy(
      intent: Cat21Intent,
      resolved?: Cat21ResolvedActionFacts
    ): { allowed: true } | { allowed: false; reason: string; detail?: string } {
      const state = getState();
      return evaluateCat21Caps(
        {
          policy: selectAgentPolicyForAccount(state, accountId),
          spentToday,
          ownAddresses: getOwnAddresses(),
          paymentAddress: getPaymentAddress(),
        },
        intent,
        resolved
      );
    },
  };
}
