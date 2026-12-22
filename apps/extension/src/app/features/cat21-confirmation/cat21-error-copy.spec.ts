import {
  CONSENT_STALE,
  InscribeInputError,
  Network,
  assetConsentFactsOf,
  assetConsentRequest,
  describeTxFailure,
} from 'ordpool-sdk/core';
import { describe, expect, it } from 'vitest';

import { SpendRefusedError } from '@shared/cat21-spend-messages';

import {
  clickRefusalView,
  humanizeCat21Error,
  outcomeHoldsApprove,
  refusalHoldsApprove,
  refusedAllowlistAddress,
  shownConsentRefusal,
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
      'A coin this transaction spends is already spent or no longer available. Nothing was sent. Refresh your wallet and try again.'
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

  // As the popup's signature reports them (`SpendRefusedError`) and the agent's signer.
  it.each([
    // The limit per action and the daily one both answer `over-limit`.
    ['over-limit', 'This is more than your spending limits allow, so nothing was signed.'],
    [
      'booking-unclear',
      'The daily limit could not be checked, so nothing was signed. Try again in a moment.',
    ],
    [
      'no-answer',
      'The daily limit could not be checked, so nothing was signed. Try again in a moment.',
    ],
    [
      'read-failed',
      'The daily limit could not be checked, so nothing was signed. Try again in a moment.',
    ],
    [
      'persist-failed',
      'The daily limit could not be checked, so nothing was signed. Try again in a moment.',
    ],
    [
      'spend-ledger-failed',
      'The daily limit could not be checked, so nothing was signed. Try again in a moment.',
    ],
    [
      'policy-unreadable',
      'Your spending limits could not be read, so nothing was signed. Try again in a moment.',
    ],
  ])('a spend the daily limit did not take says that nothing was signed: %s', (reason, text) => {
    const refused = new SpendRefusedError(reason).message;
    expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${refused}`)).toBe(text);
    expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${reason}`)).toBe(text);
  });

  it('a node that answers in such words is no refusal of the daily limit', () => {
    const text = humanizeCat21Error('broadcast-failed', 'broadcast HTTP 500: over-limit');
    expect(text).toBe('Something went wrong. Check your wallet activity before you try again.');
  });

  it('an ask not confirmed or a bid the orderbook did not take is not a network refusal', () => {
    expect(humanizeCat21Error('broadcast-failed', 'ask-cancelled: closed')).toBe(
      'The ask was not published. Start again when you are ready.'
    );
    expect(humanizeCat21Error('broadcast-failed', 'bid-post-failed: rate-limited')).toBe(
      'Your bid could not be posted to the orderbook. Nothing was sent. Try again in a moment.'
    );
    expect(humanizeCat21Error('broadcast-failed', 'ask-publish-failed: rate-limited')).toBe(
      'Your ask could not be published to the orderbook. Nothing was sent. Try again in a moment.'
    );
  });

  it('an ask or a bid the orderbook may have is not called unsent', () => {
    expect(
      humanizeCat21Error('broadcast-failed', 'ask-publish-failed: network-error: timeout')
    ).toBe('It is not certain that your ask reached the orderbook. Try again in 10 minutes.');
    expect(humanizeCat21Error('broadcast-failed', 'bid-post-failed: network-error: timeout')).toBe(
      'It is not certain that your bid reached the orderbook. Try again in 10 minutes.'
    );
  });

  it.each([
    // The service worker's reasons that no signature of the person's own meets.
    'no-active-account',
    'invalid-psbt',
    'invalid-request',
    'sender-refused',
    'foreign-input-named',
    'own-input-not-named',
    'a-reason-of-tomorrow',
  ])('a spend refused as %s was not signed, and never sends to the activity', reason => {
    const { message } = new SpendRefusedError(reason);
    expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${message}`)).toBe(
      'The wallet could not approve this spend, so nothing was signed.'
    );
  });

  it('a spend refused because the account was changed says so', () => {
    const { message } = new SpendRefusedError('account-changed');
    expect(humanizeCat21Error('broadcast-failed', `sign-failed: ${message}`)).toBe(
      'The account was changed in the meantime, so nothing was signed. Start again.'
    );
  });

  it('a failed signature that was no refused spend still names what to check', () => {
    expect(humanizeCat21Error('broadcast-failed', 'sign-failed: a spend-refused: text')).toBe(
      describeTxFailure('sign-failed: a spend-refused: text').userMessage
    );
  });

  it("an ask held back over the cat's coin says why", () => {
    expect(
      humanizeCat21Error('broadcast-failed', 'ask-publish-failed: coin-already-spent: any text')
    ).toBe("This cat's coin was spent by another transaction, so your ask was not published.");
    expect(
      humanizeCat21Error('broadcast-failed', 'ask-publish-failed: coin-maybe-spent: any text')
    ).toBe(
      "This cat's coin may have been spent by another transaction, so your ask was not published. Try again in 10 minutes."
    );
    expect(
      humanizeCat21Error('broadcast-failed', 'ask-publish-failed: spent-coins-unreadable: any text')
    ).toBe(
      'The wallet could not check which coins are already spent, so your ask was not published.'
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
    ).toBe('The address bcrt1qgg…n55pn38v is not on your allowed list. Add it in settings.');
    // An action whose parties are missing names none.
    expect(
      humanizeCat21Error(
        'policy-denied',
        'counterparty-not-allowed: (missing counterparty address)'
      )
    ).toBe('This address is not on your allowed list. Add it in settings.');
    expect(humanizeCat21Error('policy-denied', 'spend-above-daily-cap: 15000 + 9000 > 20000')).toBe(
      'This is over your daily spending limit. Raise it in settings, or try tomorrow.'
    );
    expect(humanizeCat21Error('policy-denied', 'spend-above-action-cap: 26200 > 10000')).toBe(
      'This is over your per-action spending limit. Raise it in settings.'
    );
  });

  it('a new start is asked for only where the request itself has to change', () => {
    expect(humanizeCat21Error('policy-denied', 'fee-rate-above-ceiling: 60 > 50')).toBe(
      'This fee is above your limit. Raise the limit in settings, or start again with a lower fee.'
    );
    expect(humanizeCat21Error('policy-denied', 'price-below-floor: 999 < 1000')).toBe(
      'This price is below your floor. Raise the price, then start again.'
    );
  });

  it('names each operation-gate refusal as it arrives (intent-invariant-violated: reason: detail)', () => {
    expect(
      humanizeCat21Error('intent-invariant-violated', 'operation-kind-not-allowed: cat21_place_bid')
    ).toBe('Your agent settings do not allow this action. Turn it on in settings.');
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
