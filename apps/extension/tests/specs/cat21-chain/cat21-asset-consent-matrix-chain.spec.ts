import { type BrowserContext, type Page, expect } from '@playwright/test';
import { formatRunePile, keepNumbersOnOneLine, rareSatInSentence } from 'ordpool-sdk/core';
import {
  type SeededCatCoin,
  type StockOrdOutput,
  getStockOrdOutput,
  getStockOrdSatPlace,
  seedCatCoin,
  waitForCat21OrdSatpoint,
  waitForOrdStockSatpoint,
} from 'ordpool-sdk/e2e';

import { test } from '../../fixtures/fixtures';
import {
  type BroadcastCapture,
  approveUntilBroadcast,
  captureCat21Result,
  cat21OrdKeyOf,
  fundCleanCoin,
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
  waitEsploraSynced,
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
 * The extra is a second cat on another sat of the coin (`twoCatsOnTwoSats`),
 * an ord inscription on another sat, a rune balance on the coin, or a rare sat
 * on another sat; the last three come from the SDK's seed (`seedCatCoin` with
 * its extras), which checks each asset against its index before the test starts.
 * A rare sat that stays with the wallet is told in one line.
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
  const { firstMintTxid, secondMintTxid, mergeTxid } = await twoCatsOnTwoSats(ordinalsAddress);
  await waitEsploraSynced();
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
  coin: { cat: { id: string; number: number } },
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
  await waitEsploraSynced();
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

/** A cat coin from the SDK's seed: the cat on its first sat, and the extra asked for. */
async function seededCoin(
  ordinalsAddress: string,
  extra: 'inscription' | 'rune'
): Promise<SeededCatCoin> {
  // An inscription at offset 1000 of a 2000-sat coin: away from the cat's sat,
  // above the dust floor (the seed's bound).
  if (extra === 'inscription') {
    return seedCatCoin({ ordinalsAddress, valueSats: 2_000, extras: { inscriptionAt: 1_000 } });
  }
  return seedCatCoin({ ordinalsAddress, extras: { rune: true } });
}

/** The send form's view of a seeded coin: the cat's mint txid and its number. */
function sendable(coin: SeededCatCoin) {
  return { cat: { id: coin.txid, number: coin.cat.catNumber } };
}

/**
 * What leaves with the coin besides the cat, named in full, from the seed and
 * from stock ord's own answer for the coin before it moves (not from the
 * wallet's reader): each ord inscription by its full id, which a statement
 * shortens (`asInStatement`) and the list above it writes out, each rune by its name and its amount as ord displays it (`formatRunePile`).
 */
function leavingItemsOf(coin: SeededCatCoin, before: StockOrdOutput): string[] {
  const runes = Object.entries(before.runes ?? {}).map(
    ([name, pile]) => `Rune ${name} ${formatRunePile(pile)}`
  );
  return [...coin.inscriptions.map(i => `Inscription ${i.id}`), ...runes];
}

/** The item as a statement names it: an inscription by the first and last eight characters of its id. */
function asInStatement(item: string): string {
  return item.replace(/^(Inscription .{8}).+(.{8})$/u, '$1…$2');
}

/** Stock ord's answer for the seeded coin, read before it moves; it carries what the seed put on it. */
async function seededOutput(coin: SeededCatCoin): Promise<StockOrdOutput> {
  const before = await getStockOrdOutput(`${coin.txid}:${coin.vout}`);
  expect([...before.inscriptions].sort()).toEqual(coin.inscriptions.map(i => i.id).sort());
  expect(Object.keys(before.runes ?? {})).toEqual(coin.runeName === null ? [] : [coin.runeName]);
  return before;
}

/**
 * Both indexes, after the transfer is mined: the cat on output 0's first sat,
 * each inscription at its own offset, the runes as they were, nothing else,
 * all at `owner`, with the incoming coin's value.
 */
async function expectSeededCoinMovedWhole(
  transferTxid: string,
  coin: SeededCatCoin,
  before: StockOrdOutput,
  owner: string
) {
  mine(1);
  await waitEsploraSynced();
  await waitOrdStockIndexed(transferTxid, 0);
  const cat = await waitForCat21OrdSatpoint(coin.cat.id, `${transferTxid}:0:0`);
  expect(cat.address).toBe(owner);
  const output = await getStockOrdOutput(`${transferTxid}:0`);
  expect(output.address).toBe(owner);
  expect(output.value).toBe(coin.value);
  expect(satAtOffset(output.sat_ranges, 0)).toBe(coin.cat.sat);
  expect([...output.inscriptions].sort()).toEqual(coin.inscriptions.map(i => i.id).sort());
  for (const inscription of coin.inscriptions) {
    const offset = offsetOf(inscription.satpoint);
    const moved = await waitForOrdStockSatpoint(inscription.id, `${transferTxid}:0:${offset}`);
    expect(moved.address).toBe(owner);
    expect(moved.sat).toBe(inscription.sat);
  }
  expect(output.runes ?? {}).toEqual(before.runes ?? {});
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
    await fundCleanCoin(paymentAddress, 0.001);
    const coin = await extrasCoin(ordinalsAddress);
    const recipient = newRegtestAddress('bech32m');

    await sendFromMyCats(page, extensionId, coin, recipient);

    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toBeVisible();
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(
        `I know that Cat #${coin.extra.number} goes to the recipient (${recipient}).`
      ),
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
    await fundCleanCoin(paymentAddress, 0.001);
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
    await fundCleanCoin(paymentAddress, 0.001);
    const coin = await extrasCoin(ordinalsAddress);

    // Agent mode on with the default policy, then the agent's request as the
    // native host stashes it; no click from here on.
    await page.goto(`chrome-extension://${extensionId}/index.html#/cat21-agent-policy`);
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'visible' });
    await page.getByTestId('cat21-agent-policy-save').click();
    await page.getByTestId('cat21-agent-policy-form').waitFor({ state: 'detached' });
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

  const extras: ('inscription' | 'rune')[] = ['inscription', 'rune'];
  for (const extra of extras) {
    const what =
      extra === 'inscription'
        ? 'an ord inscription on another sat of the cat coin'
        : 'a rune balance on the cat coin';

    test(`row 1: the extra is ${what}: sent to a foreign address, it asks for the tick first, and the recipient holds everything`, async ({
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
      await fundCleanCoin(paymentAddress, 0.001);
      const coin = await seededCoin(ordinalsAddress, extra);
      const before = await seededOutput(coin);
      const items = leavingItemsOf(coin, before);
      expect(items).toHaveLength(1);
      const recipient = newRegtestAddress('bech32m');

      await sendFromMyCats(page, extensionId, sendable(coin), recipient);

      // The text: the SDK's statement names the extra, and the recipient in full.
      await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText(
        items.map(item =>
          keepNumbersOnOneLine(
            `I know that ${asInStatement(item)} goes to the recipient (${recipient}).`
          )
        )
      );
      // The id a statement shortens stands whole in the list above the box.
      await expect(page.getByTestId('cat21-asset-consent-count-row')).toHaveText(
        extra === 'inscription' ? items : []
      );
      // The gate: one unticked box, Approve held until it is ticked.
      const box = page.getByTestId('cat21-asset-consent-checkbox');
      await expect(box).toHaveCount(1);
      await expect(box).not.toBeChecked();
      await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
      expectNothingBroadcast(broadcasts);

      await box.check();
      await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
      const transferTxid = await approveUntilBroadcast(page, broadcasts);

      await expectSeededCoinMovedWhole(transferTxid, coin, before, recipient);
    });

    test(`row 2: the extra is ${what}: sent to the wallet’s own ordinals address, it needs no tick, and everything stays there`, async ({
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
      await fundCleanCoin(paymentAddress, 0.001);
      const coin = await seededCoin(ordinalsAddress, extra);
      const before = await seededOutput(coin);
      const items = leavingItemsOf(coin, before);
      expect(items).toHaveLength(1);

      await sendFromMyCats(page, extensionId, sendable(coin), ordinalsAddress);

      // The text: the coin's notice names the cat by its number and what the
      // coin carries besides it, the rune with its amount.
      const notice = page.getByTestId('cat21-cat-unit-confirm');
      await expect(notice).toHaveText(new RegExp(`Cat #${coin.cat.catNumber}(?![0-9])`, 'u'));
      for (const item of items)
        await expect(notice).toContainText(item.replace(/^Inscription /u, ''));
      // The gate: nothing leaves the wallet, so no statement, no box, and Approve is live.
      await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveCount(0);
      await expect(page.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
      await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
      const transferTxid = await approveUntilBroadcast(page, broadcasts);

      await expectSeededCoinMovedWhole(transferTxid, coin, before, ordinalsAddress);
    });
  }

  test('a rare sat on the cat coin: sent to a foreign address, it is named and asks for the tick first, and the recipient holds it', async ({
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
    await fundCleanCoin(paymentAddress, 0.001);
    const { coin, before, rareSat, name } = await rareSatCoin(ordinalsAddress);
    const recipient = newRegtestAddress('bech32m');

    await sendFromMyCats(page, extensionId, sendable(coin), recipient);

    await expect(page.getByTestId('cat21-asset-consent-statement')).toHaveText([
      keepNumbersOnOneLine(`I know that ${name} goes to the recipient (${recipient}).`),
    ]);
    const box = page.getByTestId('cat21-asset-consent-checkbox');
    await expect(box).toHaveCount(1);
    await expect(box).not.toBeChecked();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeDisabled();
    expectNothingBroadcast(broadcasts);

    await box.check();
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const transferTxid = await approveUntilBroadcast(page, broadcasts);

    await expectSeededCoinMovedWhole(transferTxid, coin, before, recipient);
    expect(await getStockOrdSatPlace(rareSat.sat)).toMatchObject({
      satpoint: `${transferTxid}:0:${RARE_SAT_AT}`,
      address: recipient,
    });
  });

  test('a rare sat on the cat coin: sent to the wallet’s own ordinals address, one line says it stays, and no tick is needed', async ({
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
    await fundCleanCoin(paymentAddress, 0.001);
    const { coin, before, rareSat, name } = await rareSatCoin(ordinalsAddress);

    await sendFromMyCats(page, extensionId, sendable(coin), ordinalsAddress);

    await expect(page.getByTestId('cat21-cat-unit-stays-line')).toHaveText([
      keepNumbersOnOneLine(`${name.replace(/^the /u, 'The ')} is not lost: it stays yours.`),
    ]);
    await expect(page.getByTestId('cat21-asset-consent-checkbox')).toHaveCount(0);
    await expect(page.getByTestId('cat21-confirmation-approve')).toBeEnabled();
    const transferTxid = await approveUntilBroadcast(page, broadcasts);

    await expectSeededCoinMovedWhole(transferTxid, coin, before, ordinalsAddress);
    expect(await getStockOrdSatPlace(rareSat.sat)).toMatchObject({
      satpoint: `${transferTxid}:0:${RARE_SAT_AT}`,
      address: ordinalsAddress,
    });
  });
});

/** How far into the coin of `rareSatCoin` its rare sat lies. */
const RARE_SAT_AT = 5_000;

/**
 * A 9,000-sat cat coin with a real rare sat away from the cat's sat, stock ord's
 * answer for it, and the sat as a sentence names it, from ord's `/sat`.
 */
async function rareSatCoin(ordinalsAddress: string) {
  const coin = await seedCatCoin({
    ordinalsAddress,
    valueSats: 9_000,
    extras: { rareSatAt: RARE_SAT_AT },
  });
  const { rareSat } = coin;
  if (!rareSat) throw new Error('the seed put no rare sat on the coin');
  const before = await seededOutput(coin);
  const { rarity, block } = await getStockOrdSatPlace(rareSat.sat);
  const name = rareSatInSentence({ sat: String(rareSat.sat), block, kind: rarity });
  return { coin, before, rareSat, name };
}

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
