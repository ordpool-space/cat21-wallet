import type { RootState } from '@app/store';

import { makeAgentPolicyDeps } from './agent-policy-deps';
import { Cat21Dispatcher, createCat21Dispatcher, makeWiringPendingDeps } from './cat21-dispatcher';
import type { Cat21RpcDeps } from './cat21-rpc.service';

/**
 * Per-account dispatcher factory. Composes the agent-policy slice (iter
 * 10a) with the other deps the dispatcher needs to run cat-flow actions.
 *
 * Today the only "real" deps are the agent-policy ones; the rest still
 * fall through to the wiring-pending stub from iter 9. That means:
 *
 *   - `cat21_*` calls in **manual** (popup) mode return a typed
 *     "wiring pending" denial because spendableUtxos / sign / broadcast
 *     haven't landed yet
 *   - `cat21_*` calls in **autonomous** (MCP-host bridge) mode hit the
 *     real policy gate FIRST; if the gate denies (e.g. agent mode off),
 *     the dispatcher never reaches the wiring-pending stubs and the
 *     caller gets a `{ allowed: false, reason: <typed> }` denial
 *
 * This is the intended sequencing: prove the policy gate works
 * end-to-end through the dispatcher before backfilling the
 * sign/broadcast machinery in later iterations.
 *
 * When iter 11+ lands the sign/broadcast deps, they replace the
 * `wiringPending` lines below; the agent-policy half stays untouched.
 */

// HACK -- Cat21: removed `export` (consumed by background entrypoint in a later slice). HARD RULE #5: restore on wire-up.
interface WireCat21DispatcherArgs {
  getState(): RootState;
  accountId: string;
  /** The account's spend booked today in the spend ledger (see `makeAgentPolicyDeps`). */
  spentToday(): number;
  /** The account's own payment and ordinals addresses (see `makeAgentPolicyDeps`). */
  getOwnAddresses(): string[];
  /** The account's payment address (see `makeAgentPolicyDeps`). */
  getPaymentAddress(): string;
}

export function wireCat21Dispatcher(args: WireCat21DispatcherArgs): Cat21Dispatcher {
  const agentPolicyDeps = makeAgentPolicyDeps({
    getState: args.getState,
    accountId: args.accountId,
    spentToday: args.spentToday,
    getOwnAddresses: args.getOwnAddresses,
    getPaymentAddress: args.getPaymentAddress,
  });

  const wiringPending = makeWiringPendingDeps();

  const deps: Cat21RpcDeps = {
    // Agent-policy slice (real, iter 10a):
    agentMode: agentPolicyDeps.agentMode,
    evaluateAgentPolicy: agentPolicyDeps.evaluateAgentPolicy,
    // Sign / broadcast / UTXO selection (wiring-pending, iter 11+):
    getAccountContext: wiringPending.getAccountContext,
    spendableUtxos: wiringPending.spendableUtxos,
    otherAddressFunds: wiringPending.otherAddressFunds,
    heldCoins: wiringPending.heldCoins,
    bookings: wiringPending.bookings,
    classifyOutpoint: wiringPending.classifyOutpoint,
    catUtxoContent: wiringPending.catUtxoContent,
    resolveCatUtxo: wiringPending.resolveCatUtxo,
    confirmAskPublication: wiringPending.confirmAskPublication,
    confirmAskCoin: wiringPending.confirmAskCoin,
    validateBidPsbt: wiringPending.validateBidPsbt,
    signWithConfirmation: wiringPending.signWithConfirmation,
    signSilently: wiringPending.signSilently,
    signBidInputs: wiringPending.signBidInputs,
    postBid: wiringPending.postBid,
    publishAsk: wiringPending.publishAsk,
    broadcast: wiringPending.broadcast,
  };

  return createCat21Dispatcher(deps);
}
