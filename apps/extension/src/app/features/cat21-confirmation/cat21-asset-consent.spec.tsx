// @vitest-environment jsdom
import type { AssetConsent, AssetConsentRequest } from 'ordpool-sdk/core';
import { describe, it } from 'vitest';

/**
 * Confirming, by name, that assets leave with a transfer or an accepted bid
 * (the SDK's `AssetConsentRequest`, HQ "informieren statt sperren"): the
 * manual confirm dialog shows the SDK's warning and one unticked checkbox per
 * request, labelled with the request's `statements` word for word, and holds
 * the CTA until every box is ticked. The ticked requests reach the SDK call
 * as `assetConsents: [{ token }]`. A placed bid (the buyer) stays strict, and
 * an agent (autonomous, or a request over the native host) never confirms.
 *
 * Interface sketch for the implementation commit:
 */

/** The confirmations the dialog holds: one per ticked request, by its token. */
type DialogConsents = AssetConsent[];

/** The checkbox block: one box per request, its label the request's statements. */
interface Cat21AssetConsentProps {
  request: AssetConsentRequest;
  consents: DialogConsents;
  onChange(consents: DialogConsents): void;
}

/**
 * What the dialog reads from the cat unit read: a coin whose content a
 * confirmation lifts (`readCatUtxoForTransfer` / `readCatUtxoForAccept`
 * answer `leaving`) is `needs-consent`, not `refused`; only the refusals no
 * confirmation lifts stay `refused` (for an accept: a name given twice,
 * nothing on the coin, a named item missing, an item away from offset 0).
 */
interface CatUnitConsentState {
  status: 'needs-consent';
  rule: 'transfer' | 'bid';
  outpoint: string;
  reason: string;
  message: string;
}

/**
 * Service signatures:
 *   transfer(intent, transport, selectedFundingUtxo, assetConsents: readonly AssetConsent[])
 *   acceptBid(intent, transport, assetConsents: readonly AssetConsent[])
 *   acceptBidConsentRequest(intent): Promise<AssetConsentRequest | null>
 * Consents are honoured only from the popup in manual mode; any other
 * transport or mode with consents is denied before anything is built.
 */
interface ServiceConsentSketch {
  props: Cat21AssetConsentProps;
  state: CatUnitConsentState;
}

describe('the asset consent checkbox (transfer confirm and accept bid)', () => {
  it.todo('shows the SDK warning and one unticked box per request, before the CTA');
  it.todo('labels the box with the request statements, word for word, one line each');
  it.todo('never starts ticked, not even from stored state');
  it.todo('holds the CTA until every box is ticked, and again after unticking');
  it.todo('unticks when the request token changes (another fee or coin)');
  it.todo('passes the ticked tokens to the SDK call and reaches the signer');
});

describe('transfer confirm', () => {
  it.todo('a cat coin with an inscription on another sat shows the request, CTA held until ticked');
  it.todo('a transfer to an own address creates no request');
  it.todo('a coin with no cat or an asset without a position stays refused, no box');
});

describe('accept bid confirm (the seller)', () => {
  it.todo(
    'runes, an unnamed item or unchecked content show the request; the CTA reads "Accept for N sat" once ticked'
  );
  it.todo(
    'a name given twice, nothing on the coin, a named item missing or an item away from offset 0 stay "Can’t accept this coin"'
  );
});

describe('agents and the buyer', () => {
  it.todo(
    'an agent intent carrying assetConsents is refused by the gate (INTENT_FIELDS has no assetConsents)'
  );
  it.todo('the background agent call never passes consents and refuses a coin that needs one');
  it.todo('consents from a request over the native host or in autonomous mode are denied');
  it.todo('a placed bid (the buyer) stays strict: no request, the coin is refused');
});

// Mutations the implementation commit runs: a pre-ticked box, own text instead
// of the statements, no reset on a token change, the CTA enabled before
// ticking: each turns a spec above red.
export type { ServiceConsentSketch };
