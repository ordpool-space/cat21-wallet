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
  waitEsploraSynced,
  waitForBackendAsk,
} from './regtest-harness';

const PRICE_SATS = 77_000;

/**
 * CAT-21 PATH-3 AUTONOMOUS CREATE BID: proof without a single click.
 *
 * cat21_create_ask broadcasts no transaction: it resolves the seller's cat
 * UTXO from cat21-ord, publishes the ask to the orderbook under a session for
 * the account's ordinals address, and returns it (catId, sellerUtxo, priceSats,
 * paymentAddress). So "chain truth" here is UTXO truth: on a real regtest cat,
 * the autonomous silent path must resolve the cat's REAL on-chain outpoint and
 * publish an ask pinned to it, no 546 placeholder, no wrong vout.
 *
 * With agent mode on, the spec stashes an AUTONOMOUS create-ask intent as the
 * NMH host does, arms a real capture of the result envelope the popup posts on
 * `chrome.runtime.sendMessage` (no mock: a listener in the extension's own
 * service worker), opens the confirm route in a fresh popup page, and issues NO
 * click. We
 * prove:
 *
 *   1. SILENT: the autoconfirm finalises a `kind: 'ask'` result with zero
 *      clicks (the payload reached the agent bus).
 *   2. UTXO TRUTH: the ask's sellerUtxo is the cat's REAL mint outpoint
 *      (txid:0), and catId / priceSats / paymentAddress match the intent.
 *   3. PUBLISHED: the real regtest orderbook backend (cat21-indexer, which checks
 *      the BIP-322 session and the cat's owner against the local cat21-ord)
 *      stores the ask with the intent's price and payout, under the
 *      wallet's ordinals address, on the cat's real outpoint.
 *
 * Prereqs/run: see cat21-mint-chain.spec.ts header (same stack/config,
 * including the regtest orderbook backend).
 */
test.describe('CAT-21 autonomous create bid (Path 3 / NMH, regtest)', () => {
  test('silent-builds an ask pinned to the real cat UTXO with NO click', async ({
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
    const catMintTxid = await mintCatViaRawTx(ordinalsAddress);
    await waitEsploraSynced();
    const catId = await getCatIdAtOutput(catMintTxid, 0);
    // A cat's id is its mint txid.
    expect(catId).toBe(catMintTxid);

    // Over MCP an ask pays the account's own payment address, distinct
    // from the ordinals address the cat sits on.
    const payoutAddress = paymentAddress;

    // Enable agent mode with the default permissive policy.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

    // Arm the real result-bus capture BEFORE opening the route.
    const requestId = 'e2e-autonomous-create-ask';
    const resultPromise = captureCat21Result(context, requestId);

    // Stash an AUTONOMOUS create-ask intent as the NMH host does; open it in a fresh popup page.
    await stashCat21Request(page, requestId, {
      catId,
      expectedCatIds: [catId],
      expectedInscriptionIds: [],
      priceSats: PRICE_SATS,
      paymentAddress: payoutAddress,
      mode: 'autonomous',
    });
    await openCat21RequestPopup(context, extensionId, 'cat21-create-ask-confirm', requestId);

    // 1. SILENT: the autoconfirm posts an ask result with no click.
    const result = await resultPromise;
    expect(result.ok).toBe(true);
    const value = result.value as
      | {
          kind: string;
          ask: {
            catId: string;
            sellerUtxo: { txid: string; vout: number };
            priceSats: number;
            paymentAddress: string;
          };
        }
      | undefined;
    if (!value || value.kind !== 'ask') {
      throw new Error(`expected an ask result, got ${JSON.stringify(result)}`);
    }

    // 2. UTXO TRUTH: the ask is pinned to the cat's REAL on-chain outpoint.
    expect(value.ask.catId).toBe(catId);
    expect(value.ask.sellerUtxo).toEqual({ txid: catMintTxid, vout: 0 });
    expect(value.ask.priceSats).toBe(PRICE_SATS);
    expect(value.ask.paymentAddress).toBe(payoutAddress);

    // 3. PUBLISHED: read the ask back from the backend's database, not
    // the request the wallet sent.
    const askPost = capture.orderbookPosts.find(p => p.path === '/api/v1/asks');
    if (!askPost) throw new Error('no ask was POSTed to the orderbook backend');
    const catNumber = (JSON.parse(askPost.body) as { catNumber: number }).catNumber;
    const stored = await waitForBackendAsk(catNumber);
    expect(stored.network).toBe('regtest');
    expect(stored.askSats).toBe(PRICE_SATS);
    expect(stored.payTo).toBe(payoutAddress);
    expect(stored.ordinalsAddress).toBe(ordinalsAddress);
    expect(stored.catTxid).toBe(catMintTxid);
    expect(stored.catVout).toBe(0);
  });
});
