import type { BrowserContext, Page } from '@playwright/test';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { storedWalletId } from '@tests/stored-wallet-id';

import { PAYMENT_ADDRESS, RECIPIENT, type catCoin } from './mock-plain-send-account';

/** A bid on a cat of the test account, as the seller's window gets it, and the cat's record. */

export const CAT_NUMBER = 42;
const PRICE_SATS = 50_000;

type Cat = ReturnType<typeof catCoin>;

/** What cat21-ord says about the cat on `cat`. */
export async function mockCatRecord(context: BrowserContext, cat: Cat) {
  await context.route(
    url => url.hostname === 'ord.cat21.space' && /^\/(cat|inscription)\//u.test(url.pathname),
    route =>
      route.fulfill({
        json: {
          id: `${cat.txid}i0`,
          number: CAT_NUMBER,
          satpoint: `${cat.txid}:${cat.vout}:0`,
          address: cat.address,
          content_type: null,
          height: cat.height,
          fee: 1_000,
          weight: 500,
          value: cat.value,
          block_hash: 'ab'.repeat(32),
          timestamp: 1_720_000_000,
        },
      })
  );
}

/** A buyer's bid with the buyer's input final, as the seller's window gets it. */
function bidFor(cat: Cat, runestone: string) {
  function scriptOf(address: string) {
    return btc.OutScript.encode(btc.Address().decode(address));
  }
  const bid = new btc.Transaction({ lockTime: 21, allowUnknownOutputs: true });
  bid.addInput({
    txid: cat.txid,
    index: cat.vout,
    witnessUtxo: { script: scriptOf(cat.address), amount: BigInt(cat.value) },
  });
  bid.addInput({
    txid: 'ab'.repeat(32),
    index: 1,
    witnessUtxo: { script: scriptOf(RECIPIENT), amount: 200_000n },
  });
  bid.addOutputAddress(RECIPIENT, BigInt(cat.value));
  bid.addOutputAddress(PAYMENT_ADDRESS, BigInt(PRICE_SATS + cat.value));
  if (runestone) bid.addOutput({ script: hex.decode(runestone), amount: 0n });
  // Last, because a final input fixes the outputs.
  bid.updateInput(1, {
    finalScriptWitness: [new Uint8Array([0x30, 0x01]), new Uint8Array(33)],
  });
  return hex.encode(bid.toPSBT());
}

/**
 * Stores the request to accept a bid on `cat` under `id`, and gives the page of the extension
 * that shows it. `runestone` is the script of one more output of the bid.
 */
export async function stashAcceptedBid(page: Page, id: string, cat: Cat, runestone = '') {
  const request = {
    walletId: await storedWalletId(page),
    intent: {
      mode: 'manual',
      bidPsbt: bidFor(cat, runestone),
      expectedCatId: cat.txid,
      expectedCatIds: [cat.txid],
      expectedInscriptionIds: [],
      expectedPriceSats: PRICE_SATS,
      expectedSellerUtxo: { txid: cat.txid, vout: cat.vout },
    },
    transport: 'popup',
    stashedAt: Date.now(),
  };
  await page.evaluate(({ key, stashed }) => chrome.storage.session.set({ [key]: stashed }), {
    key: `cat21-request-${id}`,
    stashed: request,
  });
  return `/cat21-accept-bid-confirm?cat21RequestId=${id}`;
}
