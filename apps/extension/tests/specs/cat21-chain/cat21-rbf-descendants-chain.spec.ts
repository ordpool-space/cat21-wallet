import { type Page, expect } from '@playwright/test';
import { ActivitySelectors } from '@tests/selectors/activity.selectors';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  approveUntilBroadcast,
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  spendUnconfirmedOutput,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * Raising the fee of a transaction that already has an unconfirmed child.
 *
 * Bitcoin Core v30.2 evicts the original together with its descendants, so the
 * replacement must pay their fees too (BIP125 rules 3 and 4). The wallet reads
 * the descendants (`/txs/outspends`, `/tx/:txid`) before it offers a fee, and
 * starts the form at a rate that pays them; a node accepts the replacement and
 * drops the child. When the descendants cannot be read, the dialog offers no
 * replacement and says why.
 *
 * The original is a CAT-21 mint the wallet makes through its own UI (paying a
 * miner address), the child a high-fee spend of that mint's output 0 by the
 * miner wallet, both left unconfirmed.
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

/** Fee rate of the child, in sat/vB: well above the mint's 5 sat/vB. */
const CHILD_FEE_RATE = 50;

/** Mints through the wallet's own form to a miner address and returns the unconfirmed txid. */
async function mintToMiner(
  page: Page,
  extensionId: string,
  broadcasts: BroadcastCapture
): Promise<string> {
  await switchToRegtestNetwork(page, extensionId);
  const fundingAddress = await readReceiveAddress(page, extensionId, 'btc');
  const { txid: fundingTxid } = await fundCleanCoin(fundingAddress, 0.001);
  await waitElectrsSynced();
  const fundingTx = await getEsploraTx(fundingTxid);
  const fundingVout = fundingTx.vout.findIndex(o => o.scriptpubkey_address === fundingAddress);
  await waitOutputIndexed(fundingTxid, fundingVout);

  await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-mint`);
  await page.getByTestId('cat21-mint-form').waitFor({ state: 'visible' });
  await page.locator('input[name="recipient"]').fill(newRegtestAddress('bech32'));
  await page.locator('input[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-mint-form-submit').click();
  return approveUntilBroadcast(page, broadcasts);
}

/** Opens the increase-fee dialog of the one pending transaction in the activity list. */
async function openIncreaseFee(page: Page, extensionId: string) {
  await page.goto(`chrome-extension://${extensionId}/index.html#/activity`);
  // Exact: the activity row is itself a button whose name contains its
  // "Increase fee" button's name.
  const increaseFee = page.getByRole('button', { name: 'Increase fee', exact: true });
  await expect(increaseFee).toHaveCount(1, { timeout: 60_000 });
  await increaseFee.click();
}

test.describe('Increase fee with unconfirmed descendants (regtest chain truth)', () => {
  test('starts at a fee that pays the child too, and the node takes the replacement', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    const mintTxid = await mintToMiner(page, extensionId, broadcasts);
    const childTxid = spendUnconfirmedOutput(mintTxid, 0, CHILD_FEE_RATE);
    const mintTx = await getEsploraTx(mintTxid);
    const childTx = await getEsploraTx(childTxid);
    expect(mintTx.status.confirmed).toBe(false);

    await openIncreaseFee(page, extensionId);
    const feeInput = page.getByTestId(ActivitySelectors.TransactionActionFeeInput);
    await expect(feeInput).toBeVisible();
    // The dialog names the child it drops along with the mint.
    await expect(page.getByTestId('increase-fee-descendants-dropped')).toContainText(
      `${childTxid.slice(0, 8)}…${childTxid.slice(-8)}`
    );
    // The form's start rate pays the mint's and the child's fee over the
    // replacement's vsize, which is the mint's plus room for longer signatures
    // (half a vbyte per input, rounded up): at most the mint's plus one vbyte
    // per input. Without the child's fee the start rate is far below this.
    const startRate = Number(await feeInput.inputValue());
    const replacementVsizeBound = Math.ceil(mintTx.weight / 4) + mintTx.vin.length;
    expect(Math.ceil(startRate * replacementVsizeBound)).toBeGreaterThanOrEqual(
      mintTx.fee + childTx.fee
    );

    const before = broadcasts.txids.length;
    await page.getByTestId(ActivitySelectors.TransactionSubmitAction).click();
    await expect.poll(() => broadcasts.txids.length, { timeout: 60_000 }).toBeGreaterThan(before);
    const replacementTxid = broadcasts.txids[broadcasts.txids.length - 1];
    expect(replacementTxid).not.toBe(mintTxid);

    // The node took the replacement: it confirms, keeps the mint's locktime,
    // and its fee covers the original's and the child's.
    mine(1);
    await waitElectrsSynced();
    const replacement = await getEsploraTx(replacementTxid);
    expect(replacement.status.confirmed).toBe(true);
    expect(replacement.locktime).toBe(21);
    expect(replacement.fee).toBeGreaterThan(mintTx.fee + childTx.fee);
  });

  test('offers no replacement when the transactions spending it cannot be read', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const broadcasts = newCapture();
    await installRegtestRoutes(context, broadcasts);
    await page.goto(`chrome-extension://${extensionId}/index.html`);
    await onboardingPage.signInWithTestAccount(extensionId);

    await mintToMiner(page, extensionId, broadcasts);
    // Registered after the regtest routes, so it answers first.
    await context.route(
      url => url.pathname.endsWith('/txs/outspends'),
      route => route.abort()
    );

    await openIncreaseFee(page, extensionId);
    await expect(page.getByTestId('increase-fee-descendants-blocked')).toHaveText(
      'The transactions that spend this one could not be checked, so its fee cannot be raised safely now. Close this and try again in a moment.'
    );
    await expect(page.getByTestId(ActivitySelectors.TransactionActionFeeInput)).toHaveCount(0);
    await expect(page.getByTestId(ActivitySelectors.TransactionSubmitAction)).toBeDisabled();
    // Confirm the mint, so no pending transaction of the shared test account
    // carries into a later spec.
    mine(1);
  });
});
