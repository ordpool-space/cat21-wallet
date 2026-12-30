import {
  CONSENT_STALE,
  InscribeInputError,
  Network,
  assetConsentFactsOf,
  assetConsentRequest,
} from 'ordpool-sdk/core';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  BidPostError,
  bidPostSentence,
  createBidAttempt,
  refusals,
} from '@shared/cat21/bid-refusals';
import { BID_IS_KEPT } from '@shared/cat21/kept-bids';
import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { SEND_REFUSALS, SendRefusedError } from '@shared/cat21/send-refusals';

import { Cat21AskPublishError } from '@app/common/cat21-orderbook/cat21-orderbook.types';
import { initialSearchParams } from '@app/common/initial-search-params';
import {
  nothingSignedText,
  otherOwnerInRequestText,
  otherOwnerText,
  ownTexts,
  stateUnreadableText,
} from '@app/common/nothing-signed';

import {
  clickRefusalView,
  humanizeCat21Error,
  outcomeHoldsApprove,
  refusalHoldsApprove,
  refusalOpensLimits,
  refusedAllowlistAddress,
  shownConsentRefusal,
  withoutAnotherClick,
} from './cat21-error-copy';

describe('humanizeCat21Error', () => {
  it('maps insufficient-funds to an actionable "add funds" step', () => {
    expect(
      humanizeCat21Error('intent-invariant-violated', 'funding-pick-failed: Insufficient funds')
    ).toBe('Add funds to your wallet, then try again.');
    expect(humanizeCat21Error('funding-pick-failed')).toBe(
      'Add funds to your wallet, then try again.'
    );
  });

  it('maps funding-selection-changed to a re-review step, not "add funds"', () => {
    const copy = humanizeCat21Error('funding-selection-changed', 'the pinned funding coin is gone');
    expect(copy).toBe(
      'The funding coin changed since you reviewed it. Check the details and approve again.'
    );
    // It is NOT the generic add-funds or broadcast message.
    expect(copy).not.toMatch(/Add funds/);
  });

  it('says that the request describes a coin differently than the network, for a bid that does', () => {
    expect(humanizeCat21Error('inbound-bid-mismatch', 'seller-coin-mismatch: another value')).toBe(
      'This request describes a coin differently than the network does, so nothing was signed.'
    );
  });

  // The three SDK expert-required messages are not a lack of funds, so none of
  // them reads "Add funds". They arrive as the service renders them: the
  // `funding-pick-failed:` prefix plus the SDK message.
  function blocked(sdkMessage: string): string {
    return humanizeCat21Error('intent-invariant-violated', `funding-pick-failed: ${sdkMessage}`);
  }

  it('maps "Select a funding UTXO (what the covering coins hold could not be checked)" to a try-again-later step', () => {
    expect(
      blocked('Select a funding UTXO (what the covering coins hold could not be checked)')
    ).toBe('A funding coin could not be checked for assets right now. Try again in a moment.');
  });

  it('maps "Select a funding UTXO (the covering coins carry assets the scan could not name)" to its own step, not add funds', () => {
    expect(
      blocked('Select a funding UTXO (the covering coins carry assets the scan could not name)')
    ).toBe(
      'The only coins that can pay for this carry assets that could not be identified, so none was spent. Send plain Bitcoin to your wallet, then try again.'
    );
  });

  it('maps "Select a funding UTXO (the available coins carry assets)" to its own step, not add funds', () => {
    expect(blocked('Select a funding UTXO (the available coins carry assets)')).toBe(
      'The only coins that can pay for this carry assets, so none was spent. Send plain Bitcoin to your wallet, then try again.'
    );
  });

  const MANY_ASSETS =
    'The only coins that can pay for this carry many assets, so none was spent. Send plain Bitcoin to your wallet, then try again.';

  it('maps a coin with too many assets to read by name to its own step', () => {
    expect(
      blocked('Select a funding UTXO (the only covering coins carry a large number of assets)')
    ).toBe(MANY_ASSETS);
  });

  it('follows the structured funding cause even when the SDK message wording changes', () => {
    // The SDK documents branching on `cause`, not on message text. A reworded
    // message must not fall through to the generic "Add funds".
    const reworded = 'funding-pick-failed: Select a funding UTXO (some future wording)';
    expect(humanizeCat21Error('intent-invariant-violated', reworded, 'unknown-content')).toBe(
      'A funding coin could not be checked for assets right now. Try again in a moment.'
    );
    expect(humanizeCat21Error('intent-invariant-violated', reworded, 'unnamed-assets')).toBe(
      'The only coins that can pay for this carry assets that could not be identified, so none was spent. Send plain Bitcoin to your wallet, then try again.'
    );
    expect(humanizeCat21Error('intent-invariant-violated', reworded, 'named-assets')).toBe(
      'The only coins that can pay for this carry assets, so none was spent. Send plain Bitcoin to your wallet, then try again.'
    );
    expect(humanizeCat21Error('intent-invariant-violated', reworded, 'many-assets')).toBe(
      MANY_ASSETS
    );
  });

  it("shows the SDK's sentence for a refused cat UTXO, naming what is on the coin", () => {
    // The sentence `CatUtxoRefusedError` carries (SDK cat-utxo-content.ts), as the
    // service puts it in `detail`.
    const sentence =
      'This coin carries Cat #2 and, on another sat, Cat #4. Moving it would move all of them.';
    expect(humanizeCat21Error('cat-utxo-refused', sentence)).toBe(sentence);
  });

  it('tells a refused settle that nothing was sent and the bid needs renewing', () => {
    expect(
      humanizeCat21Error(
        'broadcast-failed',
        'settle-refused: Settle refused: the seller input was not signed by the wallet'
      )
    ).toBe(
      'The signed transaction did not match the bid, so nothing was sent. Ask the buyer for a fresh bid.'
    );
  });

  it('maps asset-spend-not-permitted to its own step, not add funds', () => {
    const copy = humanizeCat21Error(
      'asset-spend-not-permitted',
      'the coin to spend carries assets and the asset-spend policy is refuse'
    );
    expect(copy).toBe(
      'The only coin that can pay for this carries assets, so it was not spent. Send plain Bitcoin to your wallet, then try again.'
    );
  });

  it('keeps "Add funds" for Insufficient funds behind funding-pick-failed', () => {
    expect(blocked('Insufficient funds')).toBe('Add funds to your wallet, then try again.');
  });

  it.each([
    ['sign-failed: ' + otherOwnerText, otherOwnerText],
    ['sign-failed: ' + otherOwnerInRequestText, otherOwnerInRequestText],
    ['sign-failed: spend-refused: account-changed', otherOwnerText],
    [
      'Error: ' + new SendRefusedError('account-changed').message,
      'The wallet is on another account now, so nothing was sent. Start again.',
    ],
    [
      'Error: ' + new SendRefusedError('network-changed').message,
      'The wallet is on another network now, so nothing was sent. Start again.',
    ],
  ])('says that the wallet is on another account or network: %s', (detail, sentence) => {
    expect(humanizeCat21Error('broadcast-failed', detail)).toBe(sentence);
  });

  it.each([nothingSignedText, stateUnreadableText])(
    'says why the wallet made no signature: %s',
    sentence => {
      expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${sentence}`)).toBe(sentence);
    }
  );

  it.each([
    ...Object.entries(ownTexts).filter(([kind]) => kind !== 'cancelled'),
    ...SEND_REFUSALS.map(reason => [reason, new SendRefusedError(reason).message]),
  ])('says why nothing was signed or sent: %s', (_, sentence) => {
    for (const step of ['', 'sign-failed: ']) {
      expect(humanizeCat21Error('broadcast-failed', step + sentence)).toBe(sentence);
    }
  });

  it.each(Object.entries(ownTexts))(
    'never says that nothing was signed when the sign-in for a signed bid is refused: %s',
    async (_, sentence) => {
      expect(humanizeCat21Error('broadcast-failed', `bid-post-failed: ${sentence}`)).toBe(
        'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.'
      );
      const bid = createBidAttempt({ open: 1 }).prepare(() => Promise.reject(new Error(sentence)));
      const told = await bid.catch((error: unknown) => String(error));
      expect(humanizeCat21Error('broadcast-failed', `bid-post-failed: ${told}`)).toBe(
        'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.'
      );
    }
  );

  it('says of a signature the person cancelled also that nothing was sent', () => {
    expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${ownTexts.cancelled}`)).toBe(
      'The signature was declined in the wallet. Nothing was sent.'
    );
  });

  it.each(SEND_REFUSALS)('a refusal of the send says that nothing was sent: %s', reason => {
    const { message } = new SendRefusedError(reason);
    expect(message).toContain('so nothing was sent.');
    expect(humanizeCat21Error('broadcast-failed', `bid-post-failed: ${message}`)).toBe(message);
  });

  it.each(SEND_REFUSALS)(
    'never says that nothing was sent when an earlier try may be out: %s',
    async reason => {
      const refusal = new SendRefusedError(reason);
      expect(humanizeCat21Error('result-unknown', refusal.message)).toBe(outcomeUnknownText.line);
      const bid = createBidAttempt({ open: 1 }).prepare(() => Promise.reject(refusal));
      const told = await bid.catch((error: unknown) => String(error));
      expect(humanizeCat21Error('broadcast-failed', `bid-post-failed: ${told}`)).toBe(
        'Your bid could not be posted to the orderbook this time, but an earlier try may be posted. Try again in a moment.'
      );
    }
  );

  it.each(['spend-refused', 'wallet-not-in-use'])(
    'says how to start again after another account or network, in a page and in a request window: %s',
    refusal => {
      const detail = `sign-failed: ${refusal}: account-changed`;
      expect(humanizeCat21Error('broadcast-failed', detail)).toBe(otherOwnerText);
      onTestFinished(() => initialSearchParams.delete('cat21RequestId'));
      initialSearchParams.set('cat21RequestId', 'a request');
      expect(humanizeCat21Error('broadcast-failed', detail)).toBe(otherOwnerInRequestText);
    }
  );

  it('maps a locked wallet to an unlock step', () => {
    expect(humanizeCat21Error('agent-disabled', 'wallet-locked')).toBe(
      'Unlock your wallet, then try again.'
    );
  });

  it('maps policy limits to a settings step, per limit', () => {
    expect(humanizeCat21Error('spend-above-action-cap')).toMatch(/spending limit/);
    expect(humanizeCat21Error('fee-rate-above-ceiling')).toMatch(/fee is above your limit/);
    expect(humanizeCat21Error('policy-denied', 'counterparty-not-allowed: bcrt1qexample')).toMatch(
      /allowed list/
    );
  });

  it('maps a missing cat to a refresh step', () => {
    expect(humanizeCat21Error('intent-invariant-violated', 'cat-not-found')).toBe(
      'This cat could not be loaded. Refresh and try again.'
    );
  });

  it('names the node’s or the wallet’s reason for a failed broadcast, with what to do', () => {
    // Bitcoin Core v30.2 reject texts as electrs wraps them; the sentence is
    // the SDK's (`describeTxFailure`).
    expect(
      humanizeCat21Error(
        'broadcast-failed',
        'sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met, 100 < 141"}'
      )
    ).toBe(
      'The fee rate is below what Bitcoin nodes accept right now. Nothing was sent. Raise the fee rate and try again.'
    );
    expect(
      humanizeCat21Error(
        'broadcast-failed',
        'sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}'
      )
    ).toBe(
      'A coin this transaction spends is already spent or no longer available. Check your wallet activity before you try again: if you sent this before, it may already be on its way.'
    );
    expect(humanizeCat21Error('broadcast-failed', 'sign-failed: User rejected the request')).toBe(
      'The signature was declined in the wallet. Nothing was sent.'
    );
    // Core's replacement refusal says "insufficient fee": no lack of funds.
    expect(
      humanizeCat21Error(
        'broadcast-failed',
        'sendrawtransaction RPC error: {"code":-26,"message":"insufficient fee, rejecting replacement abc; new feerate 0.0001 <= old feerate 0.0002"}'
      )
    ).toBe(
      'This replaces a pending transaction and has to pay more than it did. Nothing was sent. Raise the fee rate and try again.'
    );
    // The agent relay could not reach the popup.
    expect(humanizeCat21Error('broadcast-failed', 'relay-error: Failed to fetch')).toBe(
      'The network could not be reached, so the transaction may not have been sent. Check your connection and your wallet history, then try again.'
    );
    // An answer the SDK cannot read says nothing about whether the node took it.
    expect(humanizeCat21Error('broadcast-failed', 'mempool rejected')).toBe(
      'Something went wrong. Check your wallet activity before you try again.'
    );
  });

  it.each(['mempool', 'mandatory'])(
    'asks to sign again, and names no other wallet, when the node refuses a signature: %s',
    kind => {
      const detail = `broadcast HTTP 400: sendrawtransaction RPC error: {"code":-26,"message":"${kind}-script-verify-flag-failed (Invalid Schnorr signature)"}`;
      expect(humanizeCat21Error('broadcast-failed', detail)).toBe(
        'The network did not accept a signature or script in this transaction, so nothing was sent. Sign it again.'
      );
    }
  );

  it('an ask not confirmed or a bid the orderbook did not take is not a network refusal', () => {
    expect(humanizeCat21Error('broadcast-failed', 'ask-cancelled: closed')).toBe(
      'The ask was not published. Start again when you are ready.'
    );
    expect(humanizeCat21Error('broadcast-failed', 'bid-post-failed: HTTP 503')).toBe(
      'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.'
    );
    // The signed bid may have arrived, so nothing says that it did not.
    expect(
      humanizeCat21Error('broadcast-failed', `bid-post-failed: network-error. ${BID_IS_KEPT}`)
    ).toBe(
      'The orderbook did not confirm your bid, so it may or may not be posted. Approve again to post the same bid.'
    );
    expect(humanizeCat21Error('broadcast-failed', 'bid-post-failed: clock-wrong: The clock')).toBe(
      "Your computer's clock seems to be wrong, so your bid was not posted. Set the clock and try again."
    );
    expect(
      humanizeCat21Error('broadcast-failed', 'ask-publish-failed: network-error: timeout')
    ).toBe(
      'Your ask could not be published to the orderbook. Nothing was sent. Try again in a moment.'
    );
  });

  it.each(['ask-publish-failed', 'bid-post-failed'])(
    '%s on a network without an orderbook says that there is none',
    code => {
      const sentence = 'There is no orderbook on this network.';
      expect(humanizeCat21Error('broadcast-failed', `${code}: ${sentence}`)).toBe(sentence);
    }
  );

  it('never says that an ask is not published when the orderbook did not confirm it', () => {
    const { message } = new Cat21AskPublishError(
      { code: 'network-error' },
      { mayBePublished: true }
    );
    expect(humanizeCat21Error('broadcast-failed', `ask-publish-failed: ${message}`)).toBe(
      'The orderbook did not confirm the ask, so it may or may not be published.'
    );
  });

  it('names an unreadable coin set and a fee rate under the relay minimum', () => {
    expect(humanizeCat21Error('build-failed', 'funding-read-failed: Failed to fetch')).toBe(
      'Your coins could not be read. Check your connection, then try again.'
    );
    // Also behind a funding-pick failure: it is no lack of funds.
    expect(
      humanizeCat21Error(
        'intent-invariant-violated',
        'funding-pick-failed: funding-read-failed: Failed to fetch'
      )
    ).toBe('Your coins could not be read. Check your connection, then try again.');
    expect(humanizeCat21Error('intent-invariant-violated', 'fee-rate-below-min-relay')).toBe(
      'The fee rate is below what Bitcoin nodes accept. Use at least 0.1\u00A0sat/vB.'
    );
  });

  it('names each policy refusal as the gate reports it (reason: detail)', () => {
    // mode-resolver's describePolicyDenial: `${reason}: ${detail}`.
    // The refused address is named, shortened, so the person knows which to add.
    expect(
      humanizeCat21Error(
        'policy-denied',
        'counterparty-not-allowed: bcrt1qgg9xq4u8dmyl7jzgkh3ew0rv0frwsn55pn38v'
      )
    ).toBe(
      'The address bcrt1qgg…n55pn38v is not on your allowed list. Add it in settings, then start again.'
    );
    // An action whose parties are missing names none.
    expect(
      humanizeCat21Error(
        'policy-denied',
        'counterparty-not-allowed: (missing counterparty address)'
      )
    ).toBe('This address is not on your allowed list. Add it in settings, then start again.');
    expect(humanizeCat21Error('policy-denied', 'spend-above-daily-cap: 15000 + 9000 > 20000')).toBe(
      'This is over your daily spending limit. Raise it in settings and start again, or try tomorrow.'
    );
    expect(humanizeCat21Error('policy-denied', 'spend-above-action-cap: 26200 > 10000')).toBe(
      'This is over your per-action spending limit. Raise it in settings, then start again.'
    );
  });

  it('names each operation-gate refusal as it arrives (intent-invariant-violated: reason: detail)', () => {
    expect(
      humanizeCat21Error('intent-invariant-violated', 'operation-kind-not-allowed: cat21_place_bid')
    ).toBe(
      'This action is not allowed in your spending limits for this account. You can allow it there.'
    );
    for (const [reason, detail] of [
      ['policy-denied', 'policy-unreadable'],
      ['broadcast-failed', 'sign-failed: spend-refused: policy-unreadable'],
    ]) {
      expect(humanizeCat21Error(reason, detail)).toBe(
        'Your spending limits could not be read, so nothing was signed. Open the limit settings and save them again.'
      );
      expect(refusalHoldsApprove(reason, detail)).toBe(true);
      expect(refusalOpensLimits(detail)).toBe(true);
    }
    expect(refusalOpensLimits('operation-kind-not-allowed: mint')).toBe(true);
    expect(refusalOpensLimits('funding-pick-failed: x')).toBe(false);
    expect(humanizeCat21Error('intent-invariant-violated', 'fee-rate-above-cap: 2000 > 1000')).toBe(
      'This fee rate is above what the wallet allows. Lower it and try again.'
    );
    expect(humanizeCat21Error('intent-invariant-violated', 'self-send: recipient')).toBe(
      'This sends to your own address. Choose another recipient.'
    );
    expect(humanizeCat21Error('policy-denied', 'malformed-numeric-field: action.spendSats')).toBe(
      'This request carries a number that is not valid, so it was not carried out. Start it again.'
    );
  });

  it('names an unreadable bid and an address for another network', () => {
    expect(
      humanizeCat21Error('intent-invariant-violated', 'bid-psbt-missing-magic-bytes: 0x00')
    ).toBe('This bid could not be read. Ask the buyer for a fresh link.');
    expect(humanizeCat21Error('intent-invariant-violated', 'recipient-wrong-network: tb1q')).toBe(
      'This address is for another Bitcoin network. Check it and try again.'
    );
  });

  it('reads the full refused address for the hover, and none for a script or a missing party', () => {
    expect(
      refusedAllowlistAddress('counterparty-not-allowed: 1BoatSLRHtKNngkdXEeobR76b53LETtpyT')
    ).toBe('1BoatSLRHtKNngkdXEeobR76b53LETtpyT');
    expect(refusedAllowlistAddress('counterparty-not-allowed: script:6a0401020304')).toBeNull();
    expect(
      refusedAllowlistAddress('counterparty-not-allowed: (missing counterparty address)')
    ).toBeNull();
    expect(refusedAllowlistAddress('spend-above-action-cap: 2 > 1')).toBeNull();
    expect(
      humanizeCat21Error('policy-denied', 'counterparty-not-allowed: script:6a0401020304')
    ).toBe(
      'This action pays an output that is not an address, so your allowed list cannot let it through.'
    );
  });

  it('falls back to a plain sentence for an unknown reason, never the code', () => {
    const out = humanizeCat21Error('some-brand-new-reason', 'weird detail');
    expect(out).toBe('This could not be completed. Refresh and try again.');
  });

  describe('no raw code or engineering vocabulary ever reaches the user', () => {
    // Every reason the rpc layer can emit, plus the details that ride inside
    // intent-invariant-violated. Returning the raw `reason` (the old
    // behaviour) makes this red: a hyphenated code is not a sentence.
    const reasons = [
      'agent-disabled',
      'asset-spend-not-permitted',
      'broadcast-failed',
      'counterparty-not-allowed',
      'spend-above-daily-cap',
      'fee-rate-above-ceiling',
      'operation-kind-not-allowed',
      'expected-price-not-positive',
      'malformed-numeric-field',
      'intent-invariant-violated',
      'payment-output-wrong-address',
      'policy-denied',
      'price-below-floor',
      'seller-coin-mismatch',
      'sighash-not-all',
      'spend-above-action-cap',
      'transport-not-trusted-for-autonomous',
      'wiring-pending',
      'wrong-price',
      // Unlisted reasons: the real risk (a lookup + guard can both pass while
      // the FALLBACK is the thing that leaks). Including these makes the
      // fallback path itself subject to the no-raw-code guard: mutating the
      // fallback to `return reason` turns this red on exactly these rows.
      'a-brand-new-unmapped-reason-code',
      'some-future-sdk-error-nobody-has-yet',
    ];
    const details = [
      undefined,
      'wallet-locked',
      'user-rejected',
      'funding-pick-failed',
      'cat-not-found',
      'cat-utxo-resolve-failed',
      'cat-data-not-loaded',
      'Insufficient funds',
      'funding-pick-failed: Select a funding UTXO (what the covering coins hold could not be checked)',
      'funding-pick-failed: Select a funding UTXO (the covering coins carry assets the scan could not name)',
      'funding-pick-failed: Select a funding UTXO (the available coins carry assets)',
    ];
    // Code-shaped fragments no sentence should contain. The strongest guard
    // is `not.toContain(reason)` below (returning the raw code fails); these
    // catch a stray engineering token leaking through a detail passthrough.
    const bannedFragments = ['psbt', 'sighash', 'nlocktime', 'regtest', 'utxo', 'invariant'];

    it('every (reason, detail) yields a second-person sentence with no raw token', () => {
      for (const reason of reasons) {
        for (const detail of details) {
          const out = humanizeCat21Error(reason, detail);
          // A finished sentence: ends with a period, starts capitalised.
          expect(out.endsWith('.')).toBe(true);
          expect(out[0]).toBe(out[0].toUpperCase());
          // Never the raw reason itself, nor any code-shaped fragment.
          const lower = out.toLowerCase();
          expect(lower).not.toContain(reason);
          for (const frag of bannedFragments) {
            expect(lower).not.toContain(frag);
          }
        }
      }
    });
  });

  it("holds Approve after a refusal by the person's own limits, not after one a retry can fix", () => {
    expect(refusalHoldsApprove('policy-denied', 'spend-above-action-cap: 2 > 1')).toBe(true);
    expect(
      refusalHoldsApprove(
        'intent-invariant-violated',
        'operation-kind-not-allowed: cat21_place_bid'
      )
    ).toBe(true);
    expect(refusalHoldsApprove('intent-invariant-violated', 'funding-pick-failed: x')).toBe(false);
    expect(refusalHoldsApprove('broadcast-failed', 'min relay fee not met')).toBe(false);
    expect(refusalHoldsApprove('agent-disabled', 'wallet-locked')).toBe(false);
  });

  it('says a transaction that may have gone out may have been sent, and holds Approve', () => {
    // The bitcoin API's answer left open whether the node took it, or the
    // answer did not come in time: approving again could send it twice.
    for (const detail of [
      'The transaction may have been sent. Check your wallet activity before you try again. (broadcast HTTP 502: bad gateway)',
      'cat21_mint timed out after 120000ms',
    ]) {
      expect(humanizeCat21Error('result-unknown', detail)).toBe(
        'The transaction may have been sent. Check your activity before you try again.'
      );
      expect(outcomeHoldsApprove('result-unknown')).toBe(true);
      // Not a limit refusal: picking another coin must not release it.
      expect(refusalHoldsApprove('result-unknown', detail)).toBe(false);
    }
    expect(outcomeHoldsApprove('broadcast-failed')).toBe(false);
  });
});

describe('a click refused for a confirmation', () => {
  /** The SDK's refusal of a mint whose confirmation no longer matches its request. */
  function staleFacts() {
    const request = assetConsentRequest({
      network: Network.Mainnet,
      action: 'mint',
      role: 'funding',
      outpoint: `${'ab'.repeat(32)}:0`,
      reason: 'funding-sat-unconfirmed',
      items: [],
      moreRareSats: null,
      unchecked: {
        destinations: [{ kind: 'fee', vout: null, script: null, address: null }],
        known: [],
      },
      reinscription: null,
    });
    const facts = assetConsentFactsOf(
      new InscribeInputError(
        CONSENT_STALE.code,
        'a confirmation given matches no current request',
        CONSENT_STALE.userMessage,
        { consentRequests: [request] }
      )
    );
    if (!facts) throw new Error('expected the stale refusal to carry its request');
    return facts;
  }

  it('shows the SDK’s sentence of the refusal (consentFacts) above the list, the stale one included, and no error of its own', () => {
    const consentFacts = staleFacts();
    expect(
      clickRefusalView({
        reason: 'intent-invariant-violated',
        detail: `asset-consent-stale: ${consentFacts.userMessage}`,
        consentFacts,
      })
    ).toEqual({
      error: null,
      consentRefusal: {
        message:
          'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.',
        tokens: consentFacts.requests.map(request => request.token),
      },
    });
  });

  it('the sentence shows while a box for a request it is about is open, and never beside another request', () => {
    const consentFacts = staleFacts();
    const { consentRefusal } = clickRefusalView({
      reason: 'intent-invariant-violated',
      consentFacts,
    });
    const [request] = consentFacts.requests;
    const other = { token: 'ab'.repeat(32) };
    // A box for its request, unticked: shown.
    expect(shownConsentRefusal(consentRefusal, [request], [])).toBe(consentFacts.userMessage);
    // Ticked: gone.
    expect(shownConsentRefusal(consentRefusal, [request], [{ token: request.token }])).toBeNull();
    // No box (the re-read found nothing), or a box for another request: never shown.
    expect(shownConsentRefusal(consentRefusal, [], [])).toBeNull();
    expect(shownConsentRefusal(consentRefusal, [other], [])).toBeNull();
    expect(shownConsentRefusal(null, [request], [])).toBeNull();
  });

  it('a refusal without consentFacts keeps the humanized copy', () => {
    const detail = 'funding-pick-failed: Insufficient funds';
    expect(clickRefusalView({ reason: 'intent-invariant-violated', detail })).toEqual({
      error: 'Add funds to your wallet, then try again.',
      consentRefusal: null,
    });
    expect(humanizeCat21Error('intent-invariant-violated', detail)).toBe(
      'Add funds to your wallet, then try again.'
    );
  });
});

describe('a sentence in a window that takes no approval any more', () => {
  const NOT_POSTED = 'The orderbook did not take your bid, so it is not posted.';
  function ofBid(code: string) {
    return bidPostSentence(new BidPostError(code, false).message) ?? '';
  }

  it.each([
    [
      ofBid('network-error'),
      'The orderbook did not confirm your bid, so it may or may not be posted.',
    ],
    [ofBid('session-expired'), `${NOT_POSTED} The orderbook did not accept your sign-in.`],
    [
      ofBid('psbt-buyer-input-unspendable'),
      `${NOT_POSTED} A coin that pays for it is already spent, or the orderbook does not know it yet.`,
    ],
    [ofBid('ord-lookup-failed'), `${NOT_POSTED} It could not check the cat just now.`],
    [ofBid('prevout-fetch-failed'), `${NOT_POSTED} It could not check your coins just now.`],
    [ofBid('rate-limited'), `${NOT_POSTED} Too many bids in a short time.`],
    [
      humanizeCat21Error('funding-selection-changed'),
      'The funding coin changed since you reviewed it.',
    ],
    [
      CONSENT_STALE.userMessage,
      'What goes along with this transaction changed after you confirmed it.',
    ],
    [
      'The coin paying for this mint carries more than 1 000 rare sats, some of which can leave your wallet with this transaction. Pick another coin.',
      'The coin paying for this mint carries more than 1 000 rare sats, some of which can leave your wallet with this transaction.',
    ],
  ])('loses its invitation to approve again or to pick another coin: %s', (sentence, rest) => {
    expect(withoutAnotherClick(sentence)).toBe(rest);
  });

  // Every code the orderbook refuses a bid with, once alone and once after an open try.
  it.each(Object.keys(refusals).flatMap(code => [false, true].map(isAfter => [code, isAfter])))(
    'asks for no further approval: %s, after an open try: %s',
    (code, isAfter) => {
      const sentence = bidPostSentence(new BidPostError(String(code), isAfter === true).message);
      expect(withoutAnotherClick(sentence ?? '')).toMatch(
        /^The orderbook did not take your bid(?!.*\bapprove\b).*\.$/iu
      );
    }
  );

  it.each([
    ofBid('cats-bundle-drift'),
    ofBid('bid-below-orderbook-floor'),
    'Add funds to your wallet, then try again.',
  ])('stays as it is without one: %s', sentence => {
    expect(withoutAnotherClick(sentence)).toBe(sentence);
  });
});

it.each(SEND_REFUSALS)('says a refusal of the wallet in its own words: %s', sendRefusal => {
  const { message } = new SendRefusedError(sendRefusal);
  const denial = { reason: 'broadcast-failed', detail: 'any text' };
  expect(clickRefusalView({ ...denial, sendRefusal }).error).toBe(message);
  expect(clickRefusalView({ ...denial, detail: message }).error).toBe(message);
});
