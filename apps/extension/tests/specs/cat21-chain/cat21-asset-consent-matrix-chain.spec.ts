import { type BrowserContext, type Page, expect } from '@playwright/test';
import { getStockOrdOutput } from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  approveUntilBroadcast,
  captureCat21Result,
  cat21OrdKeyOf,
  fundAddress,
  getCat21OrdCatPlace,
  getCatNumber,
  installRegtestRoutes,
  mine,
  newCapture,
  newRegtestAddress,
  openCat21RequestPopup,
  readReceiveAddress,
  stashCat21Request,
  switchToRegtestNetwork,
  twoCatsOnTwoSats,
  waitElectrsSynced,
  waitForCatAtOutput,
  waitOrdStockIndexed,
} from './regtest-harness';

/**
 * The asset-safety test matrix, the wallet's rows, on the regtest chain.
 *
 * Row 1: a cat coin that carries an extra, sent to a foreign address: one
 * unticked box whose text is the SDK's statement, Approve held until the tick;
 * the recipient holds the cat and the extra.
 * Row 2: the same coin sent to the wallet's own ordinals address: nothing
 * leaves, so no box and Approve is live; everything stays at the own address.
 * Row 18: an agent never confirms; its autonomous transfer of that coin is
 * refused with the coin's assets named, and nothing is broadcast.
 *
 * A person's rows start on the home screen and run by clicks only: Home, My
 * cats, Send on the cat, the form, the confirm dialog, the broadcast. The
 * setup before (sign-in, network, the receive addresses, the seeds) uses the
 * harness's own navigation; the business path starts at one load of the home
 * screen.
 *
 * The extra is a second cat on another sat of the coin (`twoCatsOnTwoSats`):
 * the regtest seeds for an ord inscription or a rune on a cat coin are not in
 * the SDK yet. The inscription and rune variants of rows 1 and 2 are marked
 * fixme below until they are.
 *
 * After the broadcast both indexes are read back: cat21-ord for each cat
 * (satpoint, address, the coin's value), and the full ord for the coin it
 * moved to (`/output`: value, address, and the sat at each cat's offset, which
 * places each cat's sat there). The coin's value equals the incoming cat
 * coin's value (matrix row 19: a cat coin's size is preserved).
 *
 * Prerequisites + run: see cat21-mint-chain.spec.ts header (same stack/config).
 */

/** A wallet signed in on regtest, with its two receive addresses and a broadcast capture. */
async function signedInOnRegtest(
  context: BrowserContext,
  page: Page,
  extensionId: string,
  signIn: () => Promise<void>
) {
  const broadcasts = newCapture();
  await installRegtestRoutes(context, broadcasts);
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await signIn();
  await switchToRegtestNetwork(page, extensionId);
  const paymentAddress = await readReceiveAddress(page, extensionId, 'btc');
  const ordinalsAddress = await readReceiveAddress(page, extensionId, 'btc-taproot');
  return { broadcasts, paymentAddress, ordinalsAddress };
}

/**
 * The sat at `offset` of a coin, from the full ord's `[start, end)` sat ranges.
 * The full ord's `/sat/<n>` places a sat only through a rare sat's satpoint or
 * the first inscription on it; without `--index-cat21` a cat is no inscription,
 * so a common sat that carries a cat has no satpoint there. Its place is read
 * from the coin's sat ranges instead; `/sat/<n>` serves an item the full ord
 * tracks itself (an ord inscription, a rare sat).
 */
function satAtOffset(ranges: readonly [number, number][], offset: number): number {
  let remaining = offset;
  for (const [start, end] of ranges) {
    if (remaining < end - start) return start + remaining;
    remaining -= end - start;
  }
  throw new Error(`offset ${offset} lies beyond the coin's sat ranges ${JSON.stringify(ranges)}`);
}

/** The offset part of a satpoint `<txid>:<vout>:<offset>`. */
function offsetOf(satpoint: string | null): number {
  const offset = satpoint?.split(':')[2];
  if (offset === undefined) throw new Error(`not a satpoint: ${String(satpoint)}`);
  return Number(offset);
}

/**
 * A coin at the wallet's ordinals address carrying cat A at offset 0 and cat C
 * on another sat, read from both indexes before it moves: each cat's offset
 * and sat, and the coin's value.
 */
async function extrasCoin(ordinalsAddress: string) {
  const { firstMintTxid, secondMintTxid, mergeTxid } = twoCatsOnTwoSats(ordinalsAddress);
  await waitElectrsSynced();
  const catId = firstMintTxid;
  const extraCatId = secondMintTxid;
  await expect
    .poll(async () => (await waitForCatAtOutput(mergeTxid, 0)).cats.slice().sort(), {
      message: `cat21-ord never listed both cats on ${mergeTxid}:0`,
    })
    .toEqual([catId, extraCatId].map(cat21OrdKeyOf).sort());
  await waitOrdStockIndexed(mergeTxid, 0);

  const coin = await getStockOrdOutput(`${mergeTxid}:0`);
  const catPlace = await getCat21OrdCatPlace(catId);
  const extraPlace = await getCat21OrdCatPlace(extraCatId);
  expect(catPlace.satpoint).toBe(`${mergeTxid}:0:0`);
  const extraOffset = offsetOf(extraPlace.satpoint);
  expect(extraOffset).toBeGreaterThan(0);
  return {
    mergeTxid,
    value: coin.value,
    cat: {
      id: catId,
      number: await getCatNumber(catId),
      offset: 0,
      sat: satAtOffset(coin.sat_ranges, 0),
    },
    extra: {
      id: extraCatId,
      number: await getCatNumber(extraCatId),
      offset: extraOffset,
      sat: satAtOffset(coin.sat_ranges, extraOffset),
    },
  };
}

type ExtrasCoin = Awaited<ReturnType<typeof extrasCoin>>;

/**
 * From the home screen by clicks only: My cats, Send on cat `catId`, the form
 * (the cat number comes prefilled), on to the confirm dialog.
 */
async function sendFromMyCats(
  page: Page,
  extensionId: string,
  coin: ExtrasCoin,
  recipient: string
) {
  await page.goto(`chrome-extension://${extensionId}/index.html`);
  await page.getByTestId('cat21-list-home-button').click();
  const send = page.getByTestId(`cat21-list-transfer-${coin.cat.id}`);
  // My cats reads cat21-ord's address index; a fresh page asks again.
  await expect
    .poll(
      async () => {
        if ((await send.count()) === 1 && (await send.isEnabled())) return true;
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        return false;
      },
      {
        timeout: 90_000,
        intervals: [3000],
        message: `My cats never offered Send on Cat #${coin.cat.number}`,
      }
    )
    .toBe(true);
  await send.click();
  await page.getByTestId('cat21-transfer-form').waitFor({ state: 'visible' });
  await expect(page.locator('input[name="catNumber"]')).toHaveValue(String(coin.cat.number));
  await page.locator('input[name="recipient"]').fill(recipient);
  await page.locator('input[name="feeRate"]').fill('5');
  await page.getByTestId('cat21-transfer-form-submit').click();
}

/**
 * Both indexes, after the transfer is mined: the coin's output 0 holds the cat
 * at offset 0 and the extra at its own offset, at `owner`, with the incoming
 * coin's value.
 */
async function expectCoinMovedWhole(transferTxid: string, coin: ExtrasCoin, owner: string) {
  mine(1);
  await waitElectrsSynced();
  await expect
    .poll(async () => (await waitForCatAtOutput(transferTxid, 0)).cats.slice().sort(), {
      message: `cat21-ord never listed the moved cats on ${transferTxid}:0`,
    })
    .toEqual([coin.cat.id, coin.extra.id, transferTxid].map(cat21OrdKeyOf).sort());
  await waitOrdStockIndexed(transferTxid, 0);

  // The full ord: the coin's value and address, and each cat's sat at its
  // offset of it, which together give the cat's satpoint there.
  const output = await getStockOrdOutput(`${transferTxid}:0`);
  expect(output.address).toBe(owner);
  expect(output.value).toBe(coin.value);
  for (const item of [coin.cat, coin.extra]) {
    expect(satAtOffset(output.sat_ranges, item.offset)).toBe(item.sat);
  }

  // cat21-ord: each cat where its sat went.
  for (const item of [coin.cat, coin.extra]) {
    expect(await getCat21OrdCatPlace(item.id)).toEqual({
      satpoint: `${transferTxid}:0:${item.offset}`,
      address: owner,
      value: coin.value,
    });
  }
}

/** Nothing has been broadcast so far. */
function expectNothingBroadcast(broadcasts: BroadcastCapture) {
  expect(broadcasts.txids).toHaveLength(0);
}

test.describe('the asset-safety matrix, the wallet’s rows (regtest chain truth)', () => {
  test('row 1: sending a cat whose coin carries another cat (second sat) to a foreign address asks for the tick first, and the recipient holds both', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await signedInOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    fundAddress(paymentAddress, 0.001);
    const coin = await extrasCoin(ordinalsAddress);
    const recipient = newRegtestAddress('bech32m');

    await sendFromMyCats(page, extensionId, coin, recipient);

    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toBeVisible();
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      `I know that Cat #${coin.extra.number} goes to the recipient (${recipient}).`,
    ]);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    expectNothingBroadcast(broadcasts);

    await box.check();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const transferTxid = await approveUntilBroadcast(page, broadcasts);

    await expectCoinMovedWhole(transferTxid, coin, recipient);
  });

  test('row 2: sending the same coin to the wallet’s own ordinals address needs no tick, and everything stays at that address', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await signedInOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    fundAddress(paymentAddress, 0.001);
    const coin = await extrasCoin(ordinalsAddress);

    await sendFromMyCats(page, extensionId, coin, ordinalsAddress);

    // The coin's notice names both cats; nothing leaves the wallet, so there is
    // no box and Approve is live.
    await expect(page.getByTestId('cat21-cat-unit-confirm')).toBeVisible();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    await expect(page.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
    const transferTxid = await approveUntilBroadcast(page, broadcasts);

    await expectCoinMovedWhole(transferTxid, coin, ordinalsAddress);
  });

  test('row 18: an agent’s autonomous transfer of the coin is refused with both cats named, and nothing is broadcast', async ({
    context,
    page,
    extensionId,
    onboardingPage,
  }) => {
    const { broadcasts, paymentAddress, ordinalsAddress } = await signedInOnRegtest(
      context,
      page,
      extensionId,
      () => onboardingPage.signInWithTestAccount(extensionId)
    );
    fundAddress(paymentAddress, 0.001);
    const coin = await extrasCoin(ordinalsAddress);

    // Agent mode on with the default policy, then the agent's request as the
    // native host stashes it; no click from here on.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-agent-policy-save').click();
    const requestId = 'e2e-matrix-row-18';
    const resultPromise = captureCat21Result(context, requestId);
    await stashCat21Request(page, requestId, {
      catId: coin.cat.id,
      recipient: newRegtestAddress('bech32m'),
      feeRate: 5,
      mode: 'autonomous',
    });
    await openCat21RequestPopup(context, extensionId, 'cat21-transfer-confirm', requestId);

    const result = await resultPromise;
    expect(result.ok).toBe(false);
    expect(result.value?.reason).toBe('cat-utxo-refused');
    expect(catIdsNamedIn(result.value?.catUtxoRefused).sort()).toEqual(
      [coin.cat.id, coin.extra.id].sort()
    );
    expectNothingBroadcast(broadcasts);
  });

  test.fixme(
    'row 1: the extra is an ord inscription on another sat of the cat coin (needs the SDK seed)',
    () => undefined
  );
  test.fixme(
    'row 1: the extra is a rune balance on the cat coin (needs the SDK seed)',
    () => undefined
  );
  test.fixme(
    'row 2: the extra is an ord inscription on another sat of the cat coin (needs the SDK seed)',
    () => undefined
  );
  test.fixme(
    'row 2: the extra is a rune balance on the cat coin (needs the SDK seed)',
    () => undefined
  );
});

/** The cat ids a `catUtxoRefused` answer names among its assets. */
function catIdsNamedIn(refusal: unknown): string[] {
  if (typeof refusal !== 'object' || refusal === null || !('assets' in refusal)) return [];
  const { assets } = refusal;
  if (!Array.isArray(assets)) return [];
  return assets.flatMap((asset: unknown) =>
    typeof asset === 'object' &&
    asset !== null &&
    'kind' in asset &&
    asset.kind === 'cat' &&
    'catId' in asset &&
    typeof asset.catId === 'string'
      ? [asset.catId]
      : []
  );
}
