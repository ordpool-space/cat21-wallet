import * as secp from '@noble/secp256k1';
import { type Page, expect } from '@playwright/test';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KnownOrdinalWalletType,
  Network,
  buildCat21BidPsbt,
  keepNumbersOnOneLine,
} from 'ordpool-sdk/core';

import { test } from '../../fixtures/fixtures';
import {
  approveUntilBroadcast,
  captureCat21Result,
  cat21OrdKeyOf,
  catWithBonusCatOnOneSat,
  fundCleanCoin,
  getCatNumber,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  openCat21RequestPopup,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  twoCatsOnTwoSats,
  waitEsploraSynced,
  waitForCatAtOutput,
  waitForUtxoAt,
  waitOrdStockIndexed,
} from './regtest-harness';

/**
 * Everything on a cat's sat moves as one unit: real cats on the regtest chain.
 *
 * A cat that has been moved once with nLockTime=21 shares its sat with the
 * bonus cat that move minted (output 0, offset 0). The wallet moves such a
 * coin and names both cats in the dialog before Approve, for a transfer and
 * for an accepted bid. An accept follows ord's `offer accept`: it names every
 * cat on the coin, and naming the cat alone is refused, naming the bonus cat.
 * A coin with a second cat on ANOTHER sat is refused: the dialog names both
 * cats and Approve stays held.
 *
 * The coins are built with bitcoind (`catWithBonusCatOnOneSat`,
 * `twoCatsOnTwoSats`), the cats indexed by cat21-ord, and the wallet reads them
 * through the SDK's `inspectCatUtxoViaOrd` like on mainnet.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR =
  process.env.CAT21_UX_CAPTURE_DIR ?? path.join(here, '../../../playwright-report/ux-capture');

/** A full-page picture of the dialog for the UX record. */
async function capture(page: Page, name: string) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(OUT_DIR, name), fullPage: true, animations: 'disabled' });
}

const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef };
const PRICE_SATS = 50_000;
const FEE_SATS = 1_000;
const BUYER_PRIV = hex.decode('1122334455667788990011223344556677889900112233445566778899001122');

/**
 * Wait until cat21-ord lists every one of `catIds` (by its key `<txid>i0`) on
 * the output and the full ord indexed it.
 */
async function waitForCatsAtOutput(txid: string, vout: number, catIds: string[]) {
  const keys = catIds.map(cat21OrdKeyOf);
  await expect
    .poll(async () => (await waitForCatAtOutput(txid, vout)).cats.slice().sort(), {
      message: `cat21-ord never listed ${catIds.join(', ')} on ${txid}:${vout}`,
    })
    .toEqual(keys.slice().sort());
  await waitOrdStockIndexed(txid, vout);
}

/** The dialog's cat line names exactly these labels, in any order. */
async function expectCatLineNames(page: Page, labels: string[]) {
  await expect(page.getByTestId('cat21-cat-unit-moves')).toBeVisible();
  const items = page.getByTestId('cat21-cat-unit-item');
  await expect(items).toHaveCount(labels.length);
  expect((await items.allTextContents()).slice().sort()).toEqual(labels.slice().sort());
}

/**
 * A cat with its bonus cat on one sat of the wallet's ordinals coin, and a
 * buyer's half-signed bid on that coin at `PRICE_SATS`.
 */
async function bidOnCatWithBonusCat(page: Page, extensionId: string) {
  const sellerPaymentAddress = await readReceiveAddress(page, extensionId, 'btc');
  const sellerOrdinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
  const { firstMintTxid, moveTxid } = await catWithBonusCatOnOneSat(sellerOrdinalsAddress);
  await waitEsploraSynced();
  const catId = firstMintTxid;
  const bonusCatId = moveTxid;
  await waitForCatsAtOutput(moveTxid, 0, [catId, bonusCatId]);
  const catNumber = await getCatNumber(catId);
  const bonusCatNumber = await getCatNumber(bonusCatId);

  const moveTx = await getEsploraTx(moveTxid);
  const catOut = moveTx.vout[0];
  if (!catOut?.scriptpubkey) throw new Error('cat output missing scriptpubkey');

  // The buyer funds and signs its inputs; the seller (the wallet) accepts.
  const buyerP2wpkh = btc.p2wpkh(secp.getPublicKey(BUYER_PRIV, true), REGTEST);
  const buyerAddress = buyerP2wpkh.address;
  if (!buyerAddress) throw new Error('failed to derive buyer address');
  await fundCleanCoin(buyerAddress, 0.01);
  await waitEsploraSynced();
  const buyerFunding = await waitForUtxoAt(buyerAddress, 1_000_000);
  const bid = buildCat21BidPsbt({
    walletType: KnownOrdinalWalletType.cat21wallet,
    network: Network.Regtest,
    sellerInput: {
      txid: moveTxid,
      vout: 0,
      value: catOut.value,
      scriptPubKey: hex.decode(catOut.scriptpubkey),
    },
    buyerInputs: [
      {
        txid: buyerFunding.txid,
        vout: buyerFunding.vout,
        value: buyerFunding.value,
        scriptPubKey: buyerP2wpkh.script,
      },
    ],
    destinations: {
      buyerReceiveAddress: buyerAddress,
      sellerPaymentAddress,
      buyerChangeAddress: buyerAddress,
    },
    priceSats: PRICE_SATS,
    feeSats: FEE_SATS,
  });
  const psbtTx = btc.Transaction.fromPSBT(bid.psbt);
  psbtTx.signIdx(BUYER_PRIV, 1, [btc.SigHash.ALL]);
  return {
    catId,
    bonusCatId,
    catNumber,
    bonusCatNumber,
    moveTxid,
    buyerAddress,
    bidPsbtBase64: base64.encode(psbtTx.toPSBT()),
  };
}

test.describe('CAT-21 cat unit (regtest chain truth)', () => {
  test('transfers a cat with its bonus cat on one sat, naming both before Approve', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    await fundCleanCoin(fundingAddress, 0.001);
    const { firstMintTxid, moveTxid } = await catWithBonusCatOnOneSat(ordinalsAddress);
    await waitEsploraSynced();
    const catId = firstMintTxid;
    const bonusCatId = moveTxid;
    await waitForCatsAtOutput(moveTxid, 0, [catId, bonusCatId]);
    const catNumber = await getCatNumber(catId);
    const bonusCatNumber = await getCatNumber(bonusCatId);

    const recipient = newRegtestAddress('bech32m');
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-transfer`);
    await page.getByTestId('cat21-transfer-form').waitFor({ state: 'visible' });
    await page.locator('input[name="catNumber"]').fill(String(catNumber));
    await page.locator('input[name="recipient"]').fill(recipient);
    await page.locator('input[name="feeRate"]').fill('5');
    await page.getByTestId('cat21-transfer-form-submit').click();

    await expectCatLineNames(page, [`Cat #${catNumber}`, `Cat #${bonusCatNumber}`]);
    await capture(page, 'cat-unit-transfer-bonus-cat.png');
    const transferTxid = await approveUntilBroadcast(page, broadcasts);

    // Both cats ride output 0 to the recipient, with the transfer's own bonus cat.
    const transferTx = await getEsploraTx(transferTxid);
    expect(transferTx.vout[0]?.scriptpubkey_address).toBe(recipient);
    mine(1);
    await waitEsploraSynced();
    await waitForCatsAtOutput(transferTxid, 0, [catId, bonusCatId, transferTxid]);
  });

  test('an accept that names only the cat on a coin with its bonus cat holds Approve on the seller’s unticked confirmation', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const deal = await bidOnCatWithBonusCat(page, extensionId);

    // ord's offer accept: everything on the seller's coin is named. Naming the
    // cat alone leaves its bonus cat unnamed: in the manual dialog the seller
    // may confirm it, and until then Approve is held and nothing goes out.
    const requestId = 'e2e-accept-bonus-cat-unnamed';
    await stashCat21Request(page, requestId, {
      bidPsbt: deal.bidPsbtBase64,
      expectedCatId: deal.catId,
      expectedCatIds: [deal.catId],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: deal.moveTxid, vout: 0 },
      mode: 'manual',
    });
    await page.goto(
      `chrome-extension://${extensionId}/index.html#/cat21-accept-bid-confirm?cat21RequestId=${requestId}`
    );

    // The dialog applies the rule execute applies, so the sentence shows before
    // the click: it names the bonus cat, the coin's items are listed, the box
    // is unticked and Approve stays disabled.
    const notice = page.getByTestId('cat21-cat-unit-confirm');
    await expect(notice).toContainText(
      `This coin also carries Cat #${deal.bonusCatNumber}, which is not named. Moving it would move it too.`
    );
    await expect(page.getByTestId('cat21-asset-consent-checkbox')).not.toBeChecked();
    const items = notice.getByTestId('cat21-cat-unit-item');
    await expect(items).toHaveCount(2);
    expect((await items.allTextContents()).slice().sort()).toEqual(
      [`Cat #${deal.catNumber}`, `Cat #${deal.bonusCatNumber}`].sort()
    );
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await capture(page, 'cat-unit-accept-bonus-cat-unnamed.png');
    expect(broadcasts.txids).toHaveLength(0);
  });

  test('the seller confirms an unnamed bonus cat in the wallet, then the accept settles', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const deal = await bidOnCatWithBonusCat(page, extensionId);

    // The same bid naming only the cat, a manual request over the native host
    // (the agent's real flow): the unnamed bonus cat leaves only with the
    // seller's own tick in the popup dialog; the request carries none.
    const requestId = 'e2e-accept-bonus-cat-confirmed';
    await stashCat21Request(page, requestId, {
      bidPsbt: deal.bidPsbtBase64,
      expectedCatId: deal.catId,
      expectedCatIds: [deal.catId],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: deal.moveTxid, vout: 0 },
      mode: 'manual',
    });
    await page.goto(
      `chrome-extension://${extensionId}/index.html#/cat21-accept-bid-confirm?cat21RequestId=${requestId}`
    );

    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(
        `I know that Cat #${deal.bonusCatNumber} goes to the buyer (${deal.buyerAddress}).`
      ),
    ]);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await capture(page, 'cat-unit-accept-consent.png');
    await box.check();
    const settleTxid = await approveUntilBroadcast(page, broadcasts);

    mine(1);
    await waitEsploraSynced();
    const settled = await waitForCatAtOutput(settleTxid, 0);
    expect(settled.address).toBe(deal.buyerAddress);
    expect(settled.cats).toEqual(
      expect.arrayContaining([deal.catId, deal.bonusCatId].map(cat21OrdKeyOf))
    );
  });

  test('accepts a bid on a cat with its bonus cat on one sat when both are named, naming both before Approve', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);
    const deal = await bidOnCatWithBonusCat(page, extensionId);

    const requestId = 'e2e-accept-bonus-cat';
    await stashCat21Request(page, requestId, {
      bidPsbt: deal.bidPsbtBase64,
      expectedCatId: deal.catId,
      expectedCatIds: [deal.catId, deal.bonusCatId],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: deal.moveTxid, vout: 0 },
      mode: 'manual',
    });
    await page.goto(
      `chrome-extension://${extensionId}/index.html#/cat21-accept-bid-confirm?cat21RequestId=${requestId}`
    );

    await expectCatLineNames(page, [`Cat #${deal.catNumber}`, `Cat #${deal.bonusCatNumber}`]);
    await capture(page, 'cat-unit-accept-bonus-cat.png');
    const settleTxid = await approveUntilBroadcast(page, broadcasts);

    // Both cats go to the buyer on the settle's output 0.
    mine(1);
    await waitEsploraSynced();
    const settled = await waitForCatAtOutput(settleTxid, 0);
    expect(settled.address).toBe(deal.buyerAddress);
    expect(settled.cats).toEqual(
      expect.arrayContaining([deal.catId, deal.bonusCatId].map(cat21OrdKeyOf))
    );
  });

  test('a transfer of a coin with a second cat on another sat waits for the confirmation, then moves both', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    await fundCleanCoin(fundingAddress, 0.001);
    const { firstMintTxid, secondMintTxid, mergeTxid } = await twoCatsOnTwoSats(ordinalsAddress);
    await waitEsploraSynced();
    const catId = firstMintTxid;
    const otherCatId = secondMintTxid;
    await waitForCatsAtOutput(mergeTxid, 0, [catId, otherCatId]);
    const catNumber = await getCatNumber(catId);
    const otherCatNumber = await getCatNumber(otherCatId);

    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-transfer`);
    await page.getByTestId('cat21-transfer-form').waitFor({ state: 'visible' });
    await page.locator('input[name="catNumber"]').fill(String(catNumber));
    const recipient = newRegtestAddress('bech32m');
    await page.locator('input[name="recipient"]').fill(recipient);
    await page.locator('input[name="feeRate"]').fill('5');
    await page.getByTestId('cat21-transfer-form-submit').click();

    // The person confirms what leaves: the SDK's sentence names the second
    // cat, one unticked box carries the SDK's statement, and Approve waits.
    const notice = page.getByTestId('cat21-cat-unit-confirm');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(`on another sat, Cat #${otherCatNumber}`);
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(
        `I know that Cat #${otherCatNumber} goes to the recipient (${recipient}).`
      ),
    ]);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await capture(page, 'cat-unit-consent-two-sats.png');
    expect(broadcasts.txids).toHaveLength(0);

    await box.check();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const transferTxid = await approveUntilBroadcast(page, broadcasts);
    // The whole coin rides output 0 to the recipient: both cats go along.
    mine(1);
    await waitEsploraSynced();
    await waitForCatsAtOutput(transferTxid, 0, [catId, otherCatId, transferTxid]);
  });

  test('an ask of a coin with a second cat on another sat shows the refusal, Approve held', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    const { firstMintTxid, secondMintTxid, mergeTxid } = await twoCatsOnTwoSats(ordinalsAddress);
    await waitEsploraSynced();
    const catId = firstMintTxid;
    const otherCatId = secondMintTxid;
    await waitForCatsAtOutput(mergeTxid, 0, [catId, otherCatId]);
    const catNumber = await getCatNumber(catId);
    const otherCatNumber = await getCatNumber(otherCatId);

    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-create-ask`);
    await page.getByTestId('cat21-create-ask-form').waitFor({ state: 'visible' });
    await page.locator('input[name="catNumber"]').fill(String(catNumber));
    await page.locator('input[name="priceSats"]').fill('50000');
    await page.locator('input[name="paymentAddress"]').fill(paymentAddress);
    await page.getByTestId('cat21-create-ask-form-submit').click();

    const refused = page.getByTestId('cat21-cat-unit-refused');
    await expect(refused).toBeVisible();
    await expect(refused).toContainText(`Cat #${catNumber}`);
    // An ask follows ord's offer rule: the second cat sits away from the
    // coin's first sat, which no bid may move for now.
    await expect(refused).toContainText(
      `Cat #${otherCatNumber} does not sit on the first sat of this coin. A coin like this cannot be traded for now.`
    );
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    await capture(page, 'cat-unit-ask-refused-two-sats.png');
    expect(broadcasts.txids).toHaveLength(0);
  });

  test('refuses to list a coin whose second cat sits away from its first sat, naming that cat', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);
    await switchToRegtestNetwork(page, extensionId);

    const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
    const { firstMintTxid, secondMintTxid, mergeTxid } = await twoCatsOnTwoSats(ordinalsAddress);
    await waitEsploraSynced();
    const catId = firstMintTxid;
    const otherCatId = secondMintTxid;
    await waitForCatsAtOutput(mergeTxid, 0, [catId, otherCatId]);
    const otherCatNumber = await getCatNumber(otherCatId);

    // Agent mode on with the default policy, so the ask runs without a click.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });

    const requestId = 'e2e-cat-unit-ask-refused';
    const resultPromise = captureCat21Result(context, requestId);
    // Both cats are named, as ord's offer accept asks; the second one sits away
    // from the coin's first sat, which no bid may move for now.
    await stashCat21Request(page, requestId, {
      catId,
      expectedCatIds: [catId, otherCatId],
      expectedInscriptionIds: [],
      priceSats: 50_000,
      paymentAddress: newRegtestAddress('bech32'),
      mode: 'autonomous',
    });
    await openCat21RequestPopup(context, extensionId, 'cat21-create-ask-confirm', requestId);

    const result = await resultPromise;
    expect(result.ok).toBe(false);
    expect(result.value?.reason).toBe('cat-utxo-refused');
    expect(String(result.value?.detail)).toBe(
      `Cat #${otherCatNumber} does not sit on the first sat of this coin. A coin like this cannot be traded for now.`
    );
    expect(broadcasts.txids).toHaveLength(0);
  });
});
