import {
  type AgentPolicyDenyReason,
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  type Cat21GateRejectReason,
  type ExpertRequiredCause,
  NBSP,
  describeTxFailure,
} from 'ordpool-sdk/core';

import {
  COIN_NOT_AT_PAYMENT_ADDRESS,
  COIN_NOT_AT_PAYMENT_ADDRESS_SENTENCE,
} from '@shared/cat21/coin-addresses';

import {
  ASK_MAYBE_POSTED,
  ASK_NOT_POSTED,
  BID_MAYBE_POSTED,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';

import { COINS_NOT_READ, truncateMiddle } from './cat21-funding-notice.model';

/** One sentence per SDK funding-block cause. None is a lack of funds. */
const FUNDING_BLOCK_COPY: Record<ExpertRequiredCause, string> = {
  'unknown-content':
    'A funding coin could not be checked for assets right now. Try again in a moment.',
  'unnamed-assets':
    'The only coins that can pay for this carry assets that could not be identified, so none was spent. Send plain Bitcoin to your wallet, then try again.',
  'named-assets':
    'The only coins that can pay for this carry assets, so none was spent. Send plain Bitcoin to your wallet, then try again.',
};

/**
 * One sentence per reason the SDK's agent-policy gate denies with. Keyed by
 * the SDK's type, so a reason it does not emit, or a new one it adds, fails
 * the type check instead of reading the generic sentence. The dialog follows
 * the settings while it is open, so a sentence asks for a new start only where
 * the request itself has to change (its fee rate, its price).
 */
const POLICY_COPY: Record<AgentPolicyDenyReason, string> = {
  'agent-disabled':
    'Agent mode is off for this account. Turn it on in settings to let an agent do this.',
  'spend-above-action-cap': 'This is over your per-action spending limit. Raise it in settings.',
  'spend-above-daily-cap':
    'This is over your daily spending limit. Raise it in settings, or try tomorrow.',
  'fee-rate-above-ceiling':
    'This fee is above your limit. Raise the limit in settings, or start again with a lower fee.',
  'price-below-floor': 'This price is below your floor. Raise the price, then start again.',
  'counterparty-not-allowed': 'This address is not on your allowed list. Add it in settings.',
  'malformed-numeric-field':
    'This request carries a number that is not valid, so it was not carried out. Start it again.',
};

/**
 * A signature the spend ledger stopped: the agent's signer names the reason
 * alone, the popup's behind `spend-refused` (`SpendRefusedError`).
 */
const SPEND_NOT_BOOKED =
  /^sign-failed: (?:spend-refused: )?(over-limit|policy-unreadable|booking-unclear|no-answer|read-failed|persist-failed|spend-ledger-failed)$/u;

/**
 * The popup's signature behind `spend-refused`, whatever the reason: every one of
 * its signatures books first (`bookBeforeSigning`), so no key was used.
 */
const SPEND_REFUSED = /^sign-failed: spend-refused: (.*)$/su;

/** Today's spend could not be read, so no limit of the day can be checked. */
export const DAILY_LIMIT_NOT_CHECKED =
  'The daily limit could not be checked, so nothing was signed. Try again in a moment.';

const MALFORMED_REQUEST =
  'This request is not well formed, so it was not carried out. Start it again.';
const NOT_AN_ADDRESS = 'This is not a Bitcoin address. Check it and try again.';
const WRONG_NETWORK = 'This address is for another Bitcoin network. Check it and try again.';
const UNREADABLE_BID = 'This bid could not be read. Ask the buyer for a fresh link.';

/**
 * One sentence per reason the SDK's operation gate refuses an intent with,
 * keyed by its type for the same reason as POLICY_COPY.
 */
const GATE_COPY: Record<Cat21GateRejectReason, string> = {
  'intent-not-an-object': MALFORMED_REQUEST,
  'unsupported-operation-kind': MALFORMED_REQUEST,
  'operation-kind-not-allowed':
    'Your agent settings do not allow this action. Turn it on in settings.',
  'own-addresses-not-allowed': MALFORMED_REQUEST,
  'asset-consent-not-allowed':
    'Only you can confirm that assets leave with an action, so it was not carried out. Open the wallet to confirm it yourself.',
  'recipient-not-a-bitcoin-address': NOT_AN_ADDRESS,
  'recipient-wrong-network': WRONG_NETWORK,
  'recipient-not-allowed': POLICY_COPY['counterparty-not-allowed'],
  'self-send': 'This sends to your own address. Choose another recipient.',
  'tip-address-not-a-bitcoin-address': NOT_AN_ADDRESS,
  'tip-address-wrong-network': WRONG_NETWORK,
  'payment-address-not-a-bitcoin-address': NOT_AN_ADDRESS,
  'payment-address-wrong-network': WRONG_NETWORK,
  'payment-address-not-allowed': POLICY_COPY['counterparty-not-allowed'],
  'fee-rate-not-finite-number': MALFORMED_REQUEST,
  'fee-rate-not-positive': MALFORMED_REQUEST,
  'fee-rate-below-min-relay': `The fee rate is below what Bitcoin nodes accept. Use at least ${BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE}${NBSP}sat/vB.`,
  'fee-rate-above-cap': 'This fee rate is above what the wallet allows. Lower it and try again.',
  'tip-value-not-finite-number': MALFORMED_REQUEST,
  'tip-value-not-integer': MALFORMED_REQUEST,
  'tip-value-negative': MALFORMED_REQUEST,
  'tip-value-below-dust':
    'This tip is too small for its address: the Bitcoin network refuses an output that small. Raise the tip or leave it out.',
  'tip-value-above-cap': 'This tip is above what the wallet allows. Lower it and try again.',
  'cat-id-malformed': MALFORMED_REQUEST,
  'cat-id-has-inscription-suffix': MALFORMED_REQUEST,
  'price-not-finite-number': MALFORMED_REQUEST,
  'price-not-positive': MALFORMED_REQUEST,
  'price-not-integer': MALFORMED_REQUEST,
  'price-above-cap': 'This price is above what the wallet allows. Lower it and try again.',
  'expected-cat-id-malformed': MALFORMED_REQUEST,
  'expected-price-not-finite-number': MALFORMED_REQUEST,
  'expected-price-not-positive': MALFORMED_REQUEST,
  'expected-price-not-integer': MALFORMED_REQUEST,
  'expected-seller-utxo-malformed': MALFORMED_REQUEST,
  'bid-psbt-malformed': UNREADABLE_BID,
  'bid-psbt-missing-magic-bytes': UNREADABLE_BID,
  'bid-psbt-too-large': UNREADABLE_BID,
  'expected-cat-id-has-inscription-suffix': MALFORMED_REQUEST,
  'expected-cat-ids-not-an-array': MALFORMED_REQUEST,
  'expected-cat-ids-empty': MALFORMED_REQUEST,
  'expected-cat-ids-entry-malformed': MALFORMED_REQUEST,
  'expected-cat-ids-entry-has-inscription-suffix': MALFORMED_REQUEST,
  'expected-cat-ids-duplicate':
    'This request names the same cat twice. Name each once, then start again.',
  'expected-cat-ids-missing-cat':
    'This request does not name the cat it is about among the cats on its coin. Start it again.',
  'expected-inscription-ids-not-an-array': MALFORMED_REQUEST,
  'expected-inscription-id-malformed': MALFORMED_REQUEST,
  'expected-inscription-id-duplicate':
    'This request names the same inscription twice. Name each once, then start again.',
};

/**
 * The sentence for the longest code of `copy` the text names. Longest first:
 * a code can contain another ("expected-price-not-positive" contains
 * "price-not-positive").
 */
function copyForCode(copy: Record<string, string>, haystack: string): string | null {
  const match = Object.entries(copy)
    .filter(([code]) => haystack.includes(code))
    .sort(([a], [b]) => b.length - a.length)[0];
  return match ? match[1] : null;
}

/**
 * The full address an allowlist refusal names (`counterparty-not-allowed:
 * <address>`, the policy gate's detail), for the dialog to show in full on
 * hover: the list matches exactly, so the person needs the whole string. Null
 * when the refusal names none (missing parties) or names a script that is no
 * address (`script:<hex>`), which no list entry can match.
 */
export function refusedAllowlistAddress(detail: string | undefined): string | null {
  const refused = /counterparty-not-allowed: (\S+)/u.exec(detail ?? '')?.[1];
  if (refused == null || refused.startsWith('(') || refused.startsWith('script:')) return null;
  return refused;
}

/**
 * Turn a Cat21 rpc failure into ONE actionable, second-person sentence a
 * person can act on: "Add funds to your wallet, then try again." never
 * "funding-pick-failed: Insufficient funds".
 *
 * The rpc layer's `{ reason, detail }` is engineering data. This is the only
 * thing a user reads on a failed approval, so it must name a way forward and
 * never leak a raw code (§7.4 / §7.6 of `ordpool-sdk/docs/wallet-ux-round2.md`).
 * The real cause sometimes rides in `detail` (an `intent-invariant-violated`
 * carrying `funding-pick-failed` or `cat-not-found`), so both fields are
 * matched, most-specific first.
 */
export function humanizeCat21Error(
  reason: string,
  detail?: string,
  /**
   * The SDK's `expertRequiredCause` when a funding block stopped the flow (the
   * denial's structured `funding.cause`). The SDK documents branching on it, not
   * on its message wording. Omitted, the copy falls back to matching the SDK's
   * message text, which gives the same sentence.
   */
  fundingCause?: ExpertRequiredCause
): string {
  if (fundingCause) return FUNDING_BLOCK_COPY[fundingCause];

  const haystack = `${reason} ${detail ?? ''}`.toLowerCase();
  function has(...needles: string[]): boolean {
    return needles.some(n => haystack.includes(n));
  }

  // A failed broadcast is decided first: a node's text carries words the
  // rules below match (Core's replacement refusal reads "insufficient fee").
  if (reason === 'broadcast-failed') {
    // An ask the person did not confirm, an ask or a bid the orderbook did
    // not take: no transaction was involved.
    if (has('ask-cancelled')) {
      return 'The ask was not published. Start again when you are ready.';
    }
    if (has('ask-publish-failed: network-error')) return ASK_MAYBE_POSTED;
    if (has('ask-publish-failed: coin-already-spent')) return ASK_NOT_POSTED['coin-already-spent'];
    if (has('ask-publish-failed: coin-maybe-spent')) return ASK_NOT_POSTED['coin-maybe-spent'];
    if (has('ask-publish-failed: spent-coins-unreadable')) {
      return ASK_NOT_POSTED['spent-coins-unreadable'];
    }
    if (has('ask-publish-failed')) {
      return 'Your ask could not be published to the orderbook. Nothing was sent. Try again in a moment.';
    }
    if (has('bid-post-failed: network-error')) return BID_MAYBE_POSTED;
    if (has('bid-post-failed')) {
      return 'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.';
    }
    // The signed settle did not match the bid: nothing was sent, and the
    // same bid refuses again.
    if (has('settle-refused')) {
      return 'The signed transaction did not match the bid, so nothing was sent. Ask the buyer for a fresh bid.';
    }
    // The signer's own refusal, before a key was used.
    if (has(COIN_NOT_AT_PAYMENT_ADDRESS)) return COIN_NOT_AT_PAYMENT_ADDRESS_SENTENCE;
    // The limit per action or the daily one did not take the spend, which is
    // booked before the signature.
    const unbooked = SPEND_NOT_BOOKED.exec(detail ?? '')?.[1];
    if (unbooked === 'over-limit') {
      return 'This is more than your spending limits allow, so nothing was signed.';
    }
    if (unbooked === 'policy-unreadable') {
      return 'Your spending limits could not be read, so nothing was signed. Try again in a moment.';
    }
    if (unbooked != null) {
      return DAILY_LIMIT_NOT_CHECKED;
    }
    const refused = SPEND_REFUSED.exec(detail ?? '')?.[1];
    if (refused === 'account-changed') {
      return 'The account was changed in the meantime, so nothing was signed. Start again.';
    }
    if (refused != null) return 'The wallet could not approve this spend, so nothing was signed.';
    // Signing, relaying or broadcasting failed: the SDK names the node's or
    // the wallet's reason in one sentence with what to do (Bitcoin Core
    // v30.2's reject reasons). The raw text stays in `detail` for agents.
    return describeTxFailure(detail ?? '').userMessage;
  }

  // Whether the transaction went out is unknown (the node may have taken it, or
  // the answer did not come in time): approving again could send it twice.
  if (reason === 'result-unknown') {
    return 'The transaction may have been sent. Check your activity before you try again.';
  }

  // The cat UTXO carries something ord would not move with the cat: the SDK's
  // sentence names what is on the coin and why it stays.
  if (reason === 'cat-utxo-refused' && detail) return detail;

  // The coin that would pay carries assets and this path may not spend one
  // (an agent, or a click whose check named no coin): nothing was signed.
  if (has('asset-spend-not-permitted')) {
    return 'The only coin that can pay for this carries assets, so it was not spent. Send plain Bitcoin to your wallet, then try again.';
  }

  // The coin set could not be read for the funding pick; matched before the
  // funding-pick texts it may ride behind, since it is no lack of funds.
  if (has('funding-read-failed')) {
    return COINS_NOT_READ;
  }

  // The SDK's expert-required funding blocks (each text starts "Select a
  // funding UTXO"), for a denial without the structured cause. None of them is
  // a lack of funds, so none reads "Add funds"; they ride behind
  // `funding-pick-failed`, so they are matched before it.
  if (has('what the covering coins hold could not be checked')) {
    return FUNDING_BLOCK_COPY['unknown-content'];
  }
  if (has('carry assets the scan could not name')) {
    return FUNDING_BLOCK_COPY['unnamed-assets'];
  }
  if (has('the available coins carry assets')) {
    return FUNDING_BLOCK_COPY['named-assets'];
  }
  // Money first: the most common blocker.
  if (has('insufficient', 'funding-pick-failed', 'nothing covers', 'only asset coins')) {
    return 'Add funds to your wallet, then try again.';
  }
  // The funding coin shown in the preview is no longer the one that would be
  // spent, so nothing was signed: ask for a fresh look before approving.
  if (has('funding-selection-changed')) {
    return 'The funding coin changed since you reviewed it. Check the details and approve again.';
  }
  if (has('spend-ledger-not-read')) return DAILY_LIMIT_NOT_CHECKED;
  // Wallet not ready.
  if (has('wallet-locked')) return 'Unlock your wallet, then try again.';
  if (has('wiring-pending', 'wiring pending')) {
    return 'The wallet is still starting up. Try again in a moment.';
  }
  // The person cancelled: not really an error.
  if (has('user-rejected')) return 'You cancelled this. Start again when you are ready.';
  // The allowlist names the address it refused; the person adds that one.
  const refused = refusedAllowlistAddress(detail);
  if (refused != null) {
    return `The address ${truncateMiddle(refused)} is not on your allowed list. Add it in settings.`;
  }
  if (has('counterparty-not-allowed: script:')) {
    return 'This action pays an output that is not an address, so your allowed list cannot let it through.';
  }
  // The SDK's two gates, by the code they report (`reason: detail`): the
  // agent policy (its limits, the allowlist) and the operation gate (an
  // intent's shape, the wallet's own limits, the allowed actions).
  const gateSentence = copyForCode(POLICY_COPY, haystack) ?? copyForCode(GATE_COPY, haystack);
  if (gateSentence != null) return gateSentence;
  if (has('policy-denied', 'agent-disabled')) {
    return 'Your agent settings blocked this. Update them to allow it.';
  }
  // Bid and price mismatches.
  if (has('wrong-price')) return 'The price does not match the bid. Refresh and try again.';
  if (has('payment-output-wrong-address')) {
    return 'This bid pays the wrong address. Ask the buyer for a fresh bid.';
  }
  // Cat data could not load.
  if (has('cat-not-found', 'cat-utxo-resolve-failed', 'cat-data-not-loaded')) {
    return 'This cat could not be loaded. Refresh and try again.';
  }
  // Arrived on a channel that cannot approve on its own.
  if (has('transport-not-trusted-for-autonomous')) {
    return 'This needs your approval. Open it from the wallet to continue.';
  }
  // Validation or anything unmapped: still a plain sentence, never the code.
  return 'This could not be completed. Refresh and try again.';
}

/**
 * Whether a refusal holds Approve while the person's limits and today's spend
 * are what they were at the click: one by those limits (the policy gate's
 * caps, floor and allowlist under `policy-denied`; the operation gate's
 * allowed actions). HARD RULE #12 binds both modes with no override, so the
 * same click cannot succeed before the limit is changed. A different funding
 * coin can change the fee and so the spend, which is why picking one releases
 * the hold.
 */
export function refusalHoldsApprove(reason: string, detail: string | undefined): boolean {
  return reason === 'policy-denied' || (detail ?? '').includes('operation-kind-not-allowed');
}

/**
 * Whether an answer holds Approve for good in this dialog: a `result-unknown`,
 * where the transaction may have gone out. Another click, or another funding
 * coin, could send a second transaction; the person checks the activity and
 * starts again.
 */
export function outcomeHoldsApprove(reason: string): boolean {
  return reason === 'result-unknown';
}

/**
 * Whether a click's answer says that the orderbook may have an ask or a bid.
 * The person has to know it whatever else holds the button by now.
 */
export function mayBePosted(error: string | null): error is string {
  return error === ASK_MAYBE_POSTED || error === BID_MAYBE_POSTED;
}

/** A refused click's sentence and the tokens of the requests it is about. */
export interface ConsentRefusal {
  message: string;
  tokens: string[];
}

/**
 * The sentence, while a request it is about is shown and not yet confirmed:
 * a box for another request (another coin, another answer) never gets it.
 */
export function shownConsentRefusal(
  refusal: ConsentRefusal | null,
  shown: readonly { token: string }[],
  consents: readonly { token: string }[]
): string | null {
  if (refusal == null) return null;
  const open = shown.filter(request => !consents.some(c => c.token === request.token));
  return open.some(request => refusal.tokens.includes(request.token)) ? refusal.message : null;
}

/**
 * What the dialog shows for a click the service refused. A refusal that asks
 * for a confirmation carries the SDK's own sentence (`consentFacts`), the one
 * for a confirmation whose request has changed (`asset-consent-stale`)
 * included: it stands above the list of what goes along (`consentRefusal`),
 * with the tokens of the requests it is about, and the dialog reads that list
 * again. Every other refusal is humanized into the error under the list
 * (`error`).
 */
export function clickRefusalView(denial: {
  reason: string;
  detail?: string;
  funding?: { cause?: ExpertRequiredCause };
  consentFacts?: { userMessage: string; requests: readonly { token: string }[] };
}): { error: string | null; consentRefusal: ConsentRefusal | null } {
  if (denial.consentFacts) {
    return {
      error: null,
      consentRefusal: {
        message: denial.consentFacts.userMessage,
        tokens: denial.consentFacts.requests.map(request => request.token),
      },
    };
  }
  return {
    error: humanizeCat21Error(denial.reason, denial.detail, denial.funding?.cause),
    consentRefusal: null,
  };
}
