import {
  type AgentPolicyDenyReason,
  BITCOIN_MIN_RELAY_FEE_SAT_PER_VBYTE,
  type Cat21GateRejectReason,
  type ExpertRequiredCause,
  NBSP,
  type TxFailureCode,
  describeTxFailure,
} from 'ordpool-sdk/core';

import { noOrderbookSentence } from '@leather.io/models';

import { bidPostSentence } from '@shared/cat21/bid-refusals';
import { agentWindowLockedSentence } from '@shared/cat21/damaged-spend-record';
import { ASK_IS_OPEN, outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { type SendRefusal, SendRefusedError } from '@shared/cat21/send-refusals';
import {
  ACTION_NOT_ALLOWED_SENTENCE,
  limitsRefusalSentence,
} from '@shared/cat21/stored-agent-policy';

import { stoppedSentenceIn } from '@app/common/nothing-signed';
import { otherOwnerTextHere } from '@app/common/request-window';
import { coinOnNetworkCopy } from '@app/features/psbt-signer/coin-on-network';

import { type FundingNoticeModel, truncateMiddle } from './cat21-funding-notice.model';

/** The code of a signature held back because the window shows something else. */
export const SIGNED_NOT_AS_SHOWN = 'signed-not-as-shown';
/** What a person reads then, and an agent in the answer to its request. */
export const SIGNED_NOT_AS_SHOWN_SENTENCE =
  'What would be signed is not what the confirm window shows, so nothing was signed or sent. Close the window and start again.';

/** While the check of the coins has no answer yet (the SDK's code `funding-scanning`). */
const FUNDING_SCANNING = 'Still checking what the funding coins hold. Try again in a moment.';

/** One sentence per SDK funding-block cause. None is a lack of funds. */
const FUNDING_BLOCK_COPY: Record<ExpertRequiredCause, string> = {
  'unknown-content':
    'A funding coin could not be checked for assets right now. Try again in a moment.',
  'unnamed-assets':
    'The only coins that can pay for this carry assets that could not be identified, so none was spent. Send plain Bitcoin to your wallet, then try again.',
  'named-assets':
    'The only coins that can pay for this carry assets, so none was spent. Send plain Bitcoin to your wallet, then try again.',
  'many-assets':
    'The only coins that can pay for this carry many assets, so none was spent. Send plain Bitcoin to your wallet, then try again.',
};

/**
 * The wallet's own sentence for a reason of a failed broadcast. The SDK's also names another
 * wallet as a way out, for a site that any wallet can sign for.
 */
const TX_FAILURE_COPY: Partial<Record<TxFailureCode, string>> = {
  'signature-or-script-refused':
    'The network did not accept a signature or script in this transaction, so nothing was sent. Sign it again.',
};

/**
 * One sentence per reason the SDK's agent-policy gate denies with. Keyed by
 * the SDK's type, so a reason it does not emit, or a new one it adds, fails
 * the type check instead of reading the generic sentence.
 */
const POLICY_COPY: Record<AgentPolicyDenyReason, string> = {
  'agent-disabled':
    'Agent mode is off for this account. Turn it on in settings to let an agent do this.',
  'spend-above-action-cap':
    'This is over your per-action spending limit. Raise it in settings, then start again.',
  'spend-above-daily-cap':
    'This is over your daily spending limit. Raise it in settings and start again, or try tomorrow.',
  'fee-rate-above-ceiling':
    'This fee is above your limit. Lower the fee, or raise the limit in settings, then start again.',
  'price-below-floor': 'This price is below your floor. Raise the price, then start again.',
  'counterparty-not-allowed':
    'This address is not on your allowed list. Add it in settings, then start again.',
  'malformed-numeric-field':
    'This request carries a number that is not valid, so it was not carried out. Start it again.',
};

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
  'operation-kind-not-allowed': ACTION_NOT_ALLOWED_SENTENCE,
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

/** The booking could not read or write what it checks a spend against. */
const NOT_BOOKED =
  /spend-refused: (persist-failed|read-failed|sign-failed|spend-ledger-failed|storage-failed|no-answer)/u;

/**
 * A refusal by the last check before a signature (`limits-refused`, `spend-refused`), or
 * null for any other. It speaks of this click only: an earlier one may have signed.
 */
function refusedBeforeSigningSentence(haystack: string): string | null {
  const locked = /spend-refused: agent-locked(?:, opens at (least at )?(\d+))?/u.exec(haystack);
  if (locked) {
    const at = locked[2] ? Number(locked[2]) : null;
    return agentWindowLockedSentence(at !== null && locked[1] ? { atLeast: at } : at);
  }
  if (haystack.includes('record-damaged')) {
    return "The wallet's record of what you spent today is damaged, so nothing was signed this time. Do not remove the extension: that would delete the wallet stored here.";
  }
  if (/(?:spend-refused|wallet-not-in-use): account-changed/u.test(haystack)) {
    return otherOwnerTextHere();
  }
  if (NOT_BOOKED.test(haystack)) {
    return 'The wallet could not check your spending limits, so nothing was signed this time. Try again in a moment.';
  }
  const refused = /(?:limits|spend)-refused: (.*)/u.exec(haystack);
  const sentence = refused && copyForCode(POLICY_COPY, refused[1]);
  return sentence ? `${sentence} Nothing was signed this time.` : null;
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
  const bidSentence = bidPostSentence(detail ?? '');
  if (bidSentence !== null) return bidSentence;
  // Before the failed-broadcast texts: the booking's refusal arrives as one.
  const limitsSentence = limitsRefusalSentence(haystack);
  if (limitsSentence !== null) return limitsSentence;
  const lastCheckSentence = refusedBeforeSigningSentence(haystack);
  if (lastCheckSentence !== null) return lastCheckSentence;
  function has(...needles: string[]): boolean {
    return needles.some(n => haystack.includes(n));
  }

  if (has(SIGNED_NOT_AS_SHOWN)) return SIGNED_NOT_AS_SHOWN_SENTENCE;
  // A failed broadcast is decided first: a node's text carries words the
  // rules below match (Core's replacement refusal reads "insufficient fee").
  if (reason === 'broadcast-failed') {
    // A bid is signed and booked before it is posted, and the post signs in to the orderbook.
    const stoppedSentence = stoppedSentenceIn(detail ?? '', { isSigned: has('bid-post-failed') });
    if (stoppedSentence !== null) return stoppedSentence;
    if (detail?.includes(noOrderbookSentence)) return noOrderbookSentence;
    // An ask the person did not confirm, an ask or a bid the orderbook did
    // not take: no transaction was involved.
    if (has('ask-cancelled')) {
      return 'The ask was not published. Start again when you are ready.';
    }
    if (detail?.includes(ASK_IS_OPEN)) return ASK_IS_OPEN;
    if (has('ask-publish-failed')) {
      return 'Your ask could not be published to the orderbook. Nothing was sent. Try again in a moment.';
    }
    if (has('clock-wrong')) {
      return "Your computer's clock seems to be wrong, so your bid was not posted. Set the clock and try again.";
    }
    if (has('bid-post-failed')) {
      return 'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.';
    }
    // The signed settle did not match the bid: nothing was sent, and the
    // same bid refuses again.
    if (has('settle-refused')) {
      return 'The signed transaction did not match the bid, so nothing was sent. Ask the buyer for a fresh bid.';
    }
    // Signing, relaying or broadcasting failed: the SDK names the node's or
    // the wallet's reason in one sentence with what to do (Bitcoin Core
    // v30.2's reject reasons). The raw text stays in `detail` for agents.
    const { code, userMessage } = describeTxFailure(detail ?? '');
    return TX_FAILURE_COPY[code] ?? userMessage;
  }

  // Whether the transaction went out is unknown (the node may have taken it, or
  // the answer did not come in time): approving again could send it twice.
  if (reason === 'result-unknown') {
    return outcomeUnknownText.line;
  }

  // The cat UTXO carries something ord would not move with the cat: the SDK's
  // sentence names what is on the coin and why it stays.
  if (reason === 'cat-utxo-refused' && detail) return detail;
  // A coin is not what its previous transaction says: the detail is the SDK's sentence.
  if (reason === 'coin-details-differ' && detail) return detail;

  // The coin that would pay carries assets and this path may not spend one
  // (an agent, or a click whose check named no coin): nothing was signed.
  if (has('asset-spend-not-permitted')) {
    return 'The only coin that can pay for this carries assets, so it was not spent. Send plain Bitcoin to your wallet, then try again.';
  }

  if (has('funding-scanning')) return FUNDING_SCANNING;

  // The coin set could not be read for the funding pick; matched before the
  // funding-pick texts it may ride behind, since it is no lack of funds.
  if (has('funding-read-failed')) {
    return 'Your coins could not be read. Check your connection, then try again.';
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
  if (has('the only covering coins carry a large number of assets')) {
    return FUNDING_BLOCK_COPY['many-assets'];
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
    return `The address ${truncateMiddle(refused)} is not on your allowed list. Add it in settings, then start again.`;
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
  if (has('seller-coin-mismatch')) return coinOnNetworkCopy.mismatch;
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
 * Whether a refusal holds Approve until the dialog opens again: one by the
 * person's own limits (the policy gate's caps, floor and allowlist under
 * `policy-denied`; the operation gate's allowed actions; limits that cannot be
 * read). HARD RULE #12 binds
 * both modes with no override, so the same click cannot succeed; the person
 * changes the limit and starts again. A different funding coin can change the
 * fee and so the spend, which is why picking one, or new funds, release the hold.
 */
export function refusalHoldsApprove(reason: string, detail: string | undefined): boolean {
  return reason === 'policy-denied' || limitsRefusalSentence(detail ?? '') !== null;
}

/** Whether the person lifts this refusal on the limits page, so the dialog links to it. */
export function refusalOpensLimits(detail: string | undefined): boolean {
  return limitsRefusalSentence(detail ?? '') !== null;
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
 * again. What the wallet itself did not send is told in its own words, by its
 * code. Every other refusal is humanized into the error under the list
 * (`error`).
 */
export function clickRefusalView(denial: {
  reason: string;
  detail?: string;
  funding?: { cause?: ExpertRequiredCause };
  consentFacts?: { userMessage: string; requests: readonly { token: string }[] };
  anotherCoinNeeded?: { message: string };
  sendRefusal?: SendRefusal;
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
  if (denial.anotherCoinNeeded) {
    return { error: denial.anotherCoinNeeded.message, consentRefusal: null };
  }
  if (denial.sendRefusal) {
    return { error: new SendRefusedError(denial.sendRefusal).message, consentRefusal: null };
  }
  return {
    error: humanizeCat21Error(denial.reason, denial.detail, denial.funding?.cause),
    consentRefusal: null,
  };
}

/**
 * The code of a refusal: its reason, the code its detail starts with
 * (`spend-above-daily-cap: 900 + 546 > 1000`) and the cause of a funding block.
 */
export function refusalCode(denial: {
  reason: string;
  detail?: string;
  funding?: { cause?: ExpertRequiredCause };
}): string {
  const detailCode = /^[a-z0-9-]+(?=:|$)/u.exec(denial.detail ?? '')?.[0];
  return [denial.reason, detailCode, denial.funding?.cause].filter(Boolean).join(' ');
}

/** The code of an action no coin pays for: a refused pick without a coin to decide about. */
const fundsMissingCode = refusalCode({
  reason: 'intent-invariant-violated',
  detail: 'funding-pick-failed',
});

/** The code of a click whose funding coin is no longer the one the dialog showed. */
const coinChangedCode = refusalCode({ reason: 'funding-selection-changed' });

/**
 * The error of a click to show beside the notice, so the dialog says one thing
 * once (FAMILY_UX "a screen stays calm"). The notice always stays: it says why
 * Approve is held, or what a click spends. While nothing pays for the action
 * its box says that funds are missing and which limit refuses the action, so an
 * error for one of the two is dropped, told by its code (`refusalCode`), and so
 * is the one for a coin that has gone, which asks to approve again. An error in the
 * very words of the box is dropped too. Every other error stays beside it.
 */
export function errorBesideNotice(
  error: string | null,
  /** What the error is about (`refusalCode`). */
  errorCode: string | null,
  model: FundingNoticeModel,
  /** The code of the limit the box names, or null without one. */
  limitCode: string | null
): string | null {
  const boxSaysIt =
    errorCode === fundsMissingCode || errorCode === coinChangedCode || errorCode === limitCode;
  const isSameSentence = 'reason' in model && model.reason === error;
  return isSameSentence || (model.kind === 'insufficient' && boxSaysIt) ? null : error;
}

/**
 * A sentence without its invitation to approve once more or to pick another coin, for a
 * window that takes no approval any more.
 */
export function withoutAnotherClick(sentence: string): string {
  return sentence.replace(
    / (?:[^.]*\b(?:approve again|read the list below again)\b[^.]*|Pick another coin)\./iu,
    ''
  );
}
