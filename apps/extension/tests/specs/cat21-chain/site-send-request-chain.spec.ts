import { expect } from '@playwright/test';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { seeToEnd } from '@tests/fixtures/see-to-end';
import { droppedChangeLine, readSendRequest, shownBtc, textOf } from '@tests/fixtures/shown-send';
import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { seedDirtyCoin } from 'ordpool-sdk/e2e';

import { connectSite } from '../../fixtures/connected-site';
import { test } from '../../fixtures/fixtures';
import {
  fundCleanCoin,
  getEsploraTx,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  readReceiveAddress,
  switchToRegtestNetwork,
  waitElectrsSynced,
  waitOutpointClassifiedDirty,
  waitOutputIndexed,
} from './regtest-harness';

/**
 * A site's `sendTransfer` request against the regtest chain: the window shows
 * the amount, the recipient and the fee of the transaction the chain then
 * holds, with and without a change output, and a larger coin with an
 * inscription is not an input.
 *
 * The site is a page answered by a route, so no server is needed; the wallet's
 * own provider is injected into it like into any page.
 *
 * Mutation: in `determineUtxosForSpend` return the fee as size times rate; the
 * case without a change output goes RED.
 *
 * Prereqs: the regtest stack WITH the full ord (:8081), as for the other
 * cat21-chain specs.
 */
const SITE = 'http://localhost:4999/';
const CLEAN_BTC = 0.0005;
const CLEAN_SATS = 50_000;
const DIRTY_SATS = 200_000;
/** One input and two outputs at the standard rate of the stack's fee rates, 1.812 sat/vB, in sats. */
const FEE_AT_STANDARD_RATE = 256;

test.describe('A site asks for a plain BTC send (regtest)', () => {
  for (const { name, amountSats, changeOutputs } of [
    // 500 sats are left at the standard rate: less than the fee plus the dust threshold.
    { name: 'without a change output', amountSats: CLEAN_SATS - 500, changeOutputs: 0 },
    { name: 'with a change output', amountSats: 20_000, changeOutputs: 1 },
  ]) {
    test(`the window of a send ${name} shows what the chain holds`, async ({
      context,
      page,
      extensionId,
      onboardingPage,
    }) => {
      const capture = newCapture();
      await installRegtestRoutes(context, capture);
      await context.route(SITE, route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' })
      );
      await page.goto(`chrome-extension://${extensionId}/index.html`);
      await onboardingPage.signInExistingUser(generateMnemonic(wordlist));
      await switchToRegtestNetwork(page, extensionId);
      const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
      const recipient = newRegtestAddress('bech32');

      const clean = await fundCleanCoin(paymentAddress, CLEAN_BTC);
      const dirty = await seedDirtyCoin({
        asset: 'inscription',
        address: paymentAddress,
        valueSats: DIRTY_SATS,
      });
      mine(3);
      await waitElectrsSynced();
      await waitOutputIndexed(dirty.txid, dirty.vout);
      await waitOutpointClassifiedDirty(dirty.outpoint);

      await connectSite(context, SITE);
      await page.goto(SITE);
      // The content script adds the provider after the page has loaded.
      await page.waitForFunction(`'LeatherProvider' in window`);
      const popupOpened = context.waitForEvent('page');
      const params = JSON.stringify({
        recipients: [{ address: recipient, amount: String(amountSats) }],
        network: 'sbtcDevenv',
      });
      const answer = page.evaluate(
        `window.LeatherProvider.request('sendTransfer', ${params}).catch(e => e)`
      );
      const popup = await popupOpened;
      const approve = popup.getByRole('button', { name: 'Approve' });
      await expect(approve).toBeVisible();
      const recipientText = await textOf(
        popup.getByTestId(SharedComponentsSelectors.AddressDisplayer)
      );
      const request = await readSendRequest(popup);
      await seeToEnd(popup, EndOfRequestSelectors.SendTransfer);
      await approve.click();
      await expect
        .poll(() => capture.txids.length, { message: 'the send never broadcast' })
        .toBe(1);

      mine(1);
      await waitElectrsSynced();
      const tx = await getEsploraTx(capture.txids[0]);
      expect(tx.status.confirmed).toBe(true);
      expect(await answer).toMatchObject({ result: { txid: capture.txids[0] } });
      expect(tx.vin.map(i => `${i.txid}:${i.vout}`)).toEqual([clean.outpoint]);
      const [sent, ...change] = tx.vout;
      expect(sent).toMatchObject({ scriptpubkey_address: recipient, value: amountSats });
      expect(change).toHaveLength(changeOutputs);
      for (const output of change) {
        expect(output).toMatchObject({
          scriptpubkey_address: paymentAddress,
          value: CLEAN_SATS - amountSats - tx.fee,
        });
      }

      if (changeOutputs === 1) expect(tx.fee).toBe(FEE_AT_STANDARD_RATE);
      expect(recipientText.replaceAll(' ', '')).toBe(recipient);
      expect(request).toEqual({
        sending: `${amountSats / 1e8} BTC`,
        fee: shownBtc(tx.fee),
        chosenRate: '1.81 sats/vB',
        droppedChange: droppedChangeLine(tx.fee - FEE_AT_STANDARD_RATE),
      });
    });
  }
});
