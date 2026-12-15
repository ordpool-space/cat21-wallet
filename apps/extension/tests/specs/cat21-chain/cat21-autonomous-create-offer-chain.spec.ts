import { expect } from '@playwright/test';

import { test } from '../../fixtures/fixtures';
import {
  captureCat21Result,
  getCatIdAtOutput,
  installRegtestRoutes,
  mintCatViaRawTx,
  newCapture,
  openCat21RequestPopup,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitForBackendListing,
} from './regtest-harness';

const PRICE_SATS = 77_000;

/**
 * CAT-21 PATH-3 AUTONOMOUS CREATE OFFER: proof without a single click.
 *
 * cat21_create_offer broadcasts no transaction: it resolves the seller's cat
 * UTXO from cat21-ord, publishes the listing to the Bazaar under a session for
 * the account's ordinals address, and returns it (catId, sellerUtxo, priceSats,
 * paymentAddress). So "chain truth" here is UTXO truth: on a real regtest cat,
 * the autonomous silent path must resolve the cat's REAL on-chain outpoint and
 * publish a listing pinned to it, no 546 placeholder, no wrong vout.
 *
 * With agent mode on, the spec stashes an AUTONOMOUS create-offer intent as the
 * NMH host does, arms a real capture of the result envelope the popup posts on
 * `chrome.runtime.sendMessage` (no mock: a listener in the extension's own
 * service worker), opens the confirm route in a fresh popup page, and issues NO
 * click. We
 * prove:
 *
 *   1. SILENT: the autoconfirm finalises a `kind: 'listing'` result with zero
 *      clicks (the payload reached the agent bus).
 *   2. UTXO TRUTH: the listing's sellerUtxo is the cat's REAL mint outpoint
 *      (txid:0), and catId / priceSats / paymentAddress match the intent.
 *   3. PUBLISHED: the real regtest Bazaar backend (cat21-indexer, which checks
 *      the BIP-322 session and the cat's owner against the local cat21-ord)
 *      stores the listing with the intent's price and payout, under the
 *      wallet's ordinals address, on the cat's real outpoint.
 *
 * Prereqs/run: see cat21-mint-chain.spec.ts header (same stack/config,
 * including the regtest Bazaar backend).
 */
test.describe('CAT-21 autonomous create offer (Path 3 / NMH, regtest)', () => {
  test('silent-builds a listing pinned to the real cat UTXO with NO click', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const capture = newCapture();
    await installRegtestRoutes(context, capture);

    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // Mint a cat OWNED by the wallet (raw nLockTime=21 to its taproot address).
    const catMintTxid = mintCatViaRawTx(ordinalsAddress);
    await waitElectrsSynced();
    const catId = await getCatIdAtOutput(catMintTxid, 0);
    expect(catId).toMatch(/^[0-9a-f]{64}i\d+$/);

    // Over MCP a listing pays the account's own payment address, distinct
    // from the ordinals address the cat sits on.
    const payoutAddress = paymentAddress;

    // Enable agent mode with the default permissive policy.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-agent-policy-save').click();

    // Arm the real result-bus capture BEFORE opening the route.
    const requestId = 'e2e-autonomous-create-offer';
    const resultPromise = captureCat21Result(context, requestId);

    // Stash an AUTONOMOUS create-offer intent as the NMH host does; open it in a fresh popup page.
    await stashCat21Request(page, requestId, {
      catId,
      expectedInscriptionIds: [catId],
      priceSats: PRICE_SATS,
      paymentAddress: payoutAddress,
      mode: 'autonomous',
    });
    await openCat21RequestPopup(context, extensionId, 'cat21-create-offer-confirm', requestId);

    // 1. SILENT: the autoconfirm posts a listing result with no click.
    const result = await resultPromise;
    expect(result.ok).toBe(true);
    const value = result.value as
      | {
          kind: string;
          listing: {
            catId: string;
            sellerUtxo: { txid: string; vout: number };
            priceSats: number;
            paymentAddress: string;
          };
        }
      | undefined;
    if (!value || value.kind !== 'listing') {
      throw new Error(`expected a listing result, got ${JSON.stringify(result)}`);
    }

    // 2. UTXO TRUTH: the listing is pinned to the cat's REAL on-chain outpoint.
    expect(value.listing.catId).toBe(catId);
    expect(value.listing.sellerUtxo).toEqual({ txid: catMintTxid, vout: 0 });
    expect(value.listing.priceSats).toBe(PRICE_SATS);
    expect(value.listing.paymentAddress).toBe(payoutAddress);

    // 3. PUBLISHED: read the listing back from the backend's database, not
    // the request the wallet sent.
    const listingPost = capture.bazaarPosts.find(p => p.path === '/api/v1/listings');
    if (!listingPost) throw new Error('no listing was POSTed to the Bazaar backend');
    const catNumber = (JSON.parse(listingPost.body) as { catNumber: number }).catNumber;
    const stored = await waitForBackendListing(catNumber);
    expect(stored.network).toBe('regtest');
    expect(stored.askSats).toBe(PRICE_SATS);
    expect(stored.payTo).toBe(payoutAddress);
    expect(stored.ordinalsAddress).toBe(ordinalsAddress);
    expect(stored.catTxid).toBe(catMintTxid);
    expect(stored.catVout).toBe(0);
  });
});
