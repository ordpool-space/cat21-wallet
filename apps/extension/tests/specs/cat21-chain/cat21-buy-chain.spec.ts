import { expect } from '@playwright/test';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { test } from '../../fixtures/fixtures';
import {
  fundCleanCoin,
  getCatIdAtOutput,
  getCatNumber,
  getEsploraTx,
  installRegtestRoutes,
  mintCatViaRawTx,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitEsploraSynced,
  waitForBackendBids,
  waitOutputIndexed,
} from './regtest-harness';

const BID_SATS = 50_000;

// @scure/btc-signer network descriptor for regtest (bcrt), for decoding the
// bid PSBT's output scripts.
const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };

/** scriptPubKey (hex) an address decodes to, for comparing PSBT outputs by destination. */
function scriptHexFor(address: string): string {
  return hex.encode(btc.OutScript.encode(btc.Address(REGTEST).decode(address)));
}

/**
 * CAT-21 BUY — real-button proof (the buyer side of the orderbook).
 *
 * cat21_place_bid does not broadcast: the wallet builds an ord-style bid PSBT,
 * signs ONLY its own funding inputs (input 0, the seller's cat, stays unsigned
 * for the seller to accept), and POSTs it as a bid. Setup mints a cat owned by
 * a SELLER (a non-wallet address), then the spec drives the buy form via an ask
 * link (which carries the seller's payment address, per the "never derive a
 * payment address from an on-chain lookup" rule) and clicks Approve. We prove:
 *
 *   1. OWNERSHIP TRUTH — the persisted bid points at the seller cat's real
 *      on-chain UTXO (the wallet reconstructed the seller input from cat21-ord).
 *   2. INTENT TRUTH    — bidSats / sellerPaymentAddress / network read back from
 *      the REAL backend match the ask + the wallet's addresses; the bid
 *      PSBT is present.
 *
 * NO STUB: backend2.cat21.space is forwarded to the real cat21-indexer backend
 * running against regtest (the backend validates the bid's buyer inputs against
 * rbitcoin + the cat against cat21-ord, then persists it). Prereqs: the regtest
 * stack AND the backend up (see cat21-create-ask-chain.spec.ts).
 */
test.describe('CAT-21 buy (regtest chain truth)', () => {
  test('bids on a listed cat: posts a real bid to the orderbook backend', async ({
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

    const buyerFundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    // Independent oracle for the payout check below: the wallet's ordinals
    // address from the Receive UI, a surface that does not feed the buy builder.
    const buyerOrdinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');

    // Fund the buyer (the wallet). Mint a cat owned by a SELLER (non-wallet),
    // with a separate seller payment address.
    const { txid: fundingTxid } = await fundCleanCoin(buyerFundingAddress, 0.001);
    const sellerCatAddress = newRegtestAddress('bech32m');
    const sellerPaymentAddress = newRegtestAddress('bech32');
    const catMintTxid = mintCatViaRawTx(sellerCatAddress);

    await waitEsploraSynced();
    const fundingTx = await getEsploraTx(fundingTxid);
    const fundingVout = fundingTx.vout.findIndex(
      o => o.scriptpubkey_address === buyerFundingAddress
    );
    expect(fundingVout).toBeGreaterThanOrEqual(0);
    await waitOutputIndexed(fundingTxid, fundingVout);
    const catId = await getCatIdAtOutput(catMintTxid, 0);
    const catNumber = await getCatNumber(catId);

    // Drive the buy form. The ask link carries the seller's payment address, so
    // the buyer never derives it from a chain lookup.
    const askLink = `catNumber=${catNumber}&askPrice=${BID_SATS}&payTo=${sellerPaymentAddress}`;
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-buy`);
    await page.locator('input[name="buyTarget"]').fill(askLink);
    await page.getByTestId('cat21-buy-lookup').click();
    await page.getByTestId('cat21-buy-target-ready').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-buy-form').waitFor({ state: 'visible' });
    await page.locator('input[name="bidSats"]').fill(String(BID_SATS));
    await page.locator('input[name="feeRate"]').fill('5');
    await page.getByTestId('cat21-buy-form-submit').click();

    // Approve → build bid + sign buyer inputs + POST the bid (no
    // broadcast). Retry over the async funding-pick race until the bid-posted
    // acknowledgement appears.
    const approve = page.getByTestId('cat21-confirmation-approve');
    const errorLabel = page.getByTestId('cat21-confirmation-error');
    const bidPosted = page.getByTestId('cat21-bid-posted');
    await approve.waitFor({ state: 'visible' });
    await expect
      .poll(
        async () => {
          if (await bidPosted.isVisible().catch(() => false)) return true;
          if (await errorLabel.isVisible().catch(() => false)) {
            const detail = (await errorLabel.textContent()) ?? '';
            if (
              !/funding-pick-failed|Insufficient funds|cat-utxo-resolve-failed|cat-data-not-loaded/.test(
                detail
              )
            ) {
              throw new Error(`buy rejected: ${detail}`);
            }
          }
          if (await approve.isEnabled().catch(() => false)) {
            await approve.click().catch(() => undefined);
          }
          return false;
        },
        { timeout: 90_000, intervals: [1500], message: 'buy never posted a bid' }
      )
      .toBe(true);

    // Read the bid back from the REAL backend and assert what it stored.
    const bids = await waitForBackendBids(catMintTxid, 0);
    const myBid = bids.find(b => b.sellerPaymentAddress === sellerPaymentAddress);
    if (!myBid) throw new Error('backend has no bid with our seller payment address');
    expect(myBid.network).toBe('regtest');
    expect(myBid.bidSats).toBe(BID_SATS);
    expect(myBid.catTxid).toBe(catMintTxid);
    expect(myBid.catVout).toBe(0);
    expect(myBid.psbtBase64.length).toBeGreaterThan(0);

    // DESTINATION TRUTH (independent of both the wallet and the backend). The
    // backend validates output 0 against the bid's self-reported
    // buyerOrdinalsAddress, but the wallet BOTH builds the output AND reports the
    // field — a consistent ordinals/payment swap would pass by self-agreement
    // (process distance is not independence). Decode the built PSBT and assert
    // output 0 pays the wallet's ordinals address and output 1 the seller's
    // payment address, both read from the Receive UI (which does not feed the
    // builder); the two are distinct types (bcrt1p vs bcrt1q) so a swap fails.
    expect(buyerOrdinalsAddress).not.toBe(sellerPaymentAddress);
    const bidTx = btc.Transaction.fromPSBT(base64.decode(myBid.psbtBase64));
    const out0 = bidTx.getOutput(0);
    const out1 = bidTx.getOutput(1);
    if (!out0?.script || !out1?.script) {
      throw new Error('bid PSBT is missing output 0/1 scripts');
    }
    expect(hex.encode(out0.script)).toBe(scriptHexFor(buyerOrdinalsAddress));
    expect(hex.encode(out1.script)).toBe(scriptHexFor(sellerPaymentAddress));
  });
});
