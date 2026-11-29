import { type Page, expect } from '@playwright/test';
import { LEDGER_LABELS } from 'ordpool-sdk/core';

/**
 * The BTC price in the captured ordpool answer the live-net fixture serves
 * (tests/fixtures/live-net/api.ordpool.space-GET-exact-6d1ff313a8b1.json).
 */
const FIXTURE_USD_PER_BTC = 59_273;

/**
 * "1 234 sat ($0.73)" → [1234, 0.73]; the fiat half must be there. The
 * class `[ \u00A0]` accepts the space and the no-break space alike.
 */
function parseAmount(text: string): [number, number] {
  const match = /^([\d \u00A0]+)[ \u00A0]sat \(\$([\d,]+\.\d{2})\)$/u.exec(text.trim());
  if (match == null) throw new Error(`not an amount with fiat: ${text}`);
  return [Number(match[1].replace(/[ \u00A0]/gu, '')), Number(match[2].replace(/,/gu, ''))];
}

/** The dollars `sats` are worth at the fixture's price, in whole cents. */
export function usdAtFixturePrice(sats: number): number {
  return Math.round((sats * FIXTURE_USD_PER_BTC) / 1_000_000) / 100;
}

/** One row of the cost line's Details: its test id and the label it reads. */
interface CostPartExpect {
  testId: string;
  label: string;
}

/**
 * The cost line of a funded dialog: what the person pays in sats and in the
 * fixture's dollar price, the size, and behind Details the parts, which add up
 * to the total, each with its dollar value and label, then the change and the
 * coin it is paid from under the SDK's ledger labels.
 */
export async function expectCostLine(
  page: Page,
  parts: CostPartExpect[],
  /** The button's action, e.g. "Mint for"; it names the total too. */
  approveAction: string
): Promise<void> {
  // The fiat half appears once the price has loaded; wait for it, not only
  // for the line.
  const withFiat = /^[\d \u00A0]+[ \u00A0]sat \(\$[\d,]+\.\d{2}\)$/u;
  const youPay = page.getByTestId('cat21-cost-you-pay');
  await expect(youPay).toHaveText(
    /^You pay[ \u00A0][\d \u00A0]+[ \u00A0]sat \(\$[\d,]+\.\d{2}\)$/u,
    {
      timeout: 30_000,
    }
  );
  const youPayText = (await youPay.textContent()) ?? '';
  expect(youPayText).toMatch(/^You pay[ \u00A0]/u);
  const [totalSats, totalUsd] = parseAmount(youPayText.slice('You pay '.length));
  expect(totalUsd).toBe(usdAtFixturePrice(totalSats));
  await expect(page.getByTestId('cat21-confirmation-approve')).toHaveText(
    `${approveAction} ${totalSats.toLocaleString('en-US').replace(/,/gu, ' ')} sat`
  );
  await expect(page.getByTestId('cat21-cost-vsize')).toHaveText(/^[1-9][\d \u00A0]*[ \u00A0]vB$/u);

  await page.getByTestId('cat21-cost-details-toggle').click();
  let sum = 0;
  for (const { testId, label } of parts) {
    await expect(page.getByTestId(`${testId}-label`)).toHaveText(label);
    await expect(page.getByTestId(testId)).toHaveText(withFiat);
    const [sats, usd] = parseAmount((await page.getByTestId(testId).textContent()) ?? '');
    expect(usd).toBe(usdAtFixturePrice(sats));
    sum += sats;
  }
  expect(sum).toBe(totalSats);
  await expect(page.getByTestId('cat21-cost-part-change-label')).toHaveText(LEDGER_LABELS.change);
  await expect(page.getByTestId('cat21-cost-part-change')).toHaveText(withFiat);
  await expect(page.getByTestId('cat21-cost-paid-from-label')).toHaveText(LEDGER_LABELS.paidFrom);
  await expect(page.getByTestId('cat21-cost-paid-from')).toHaveText(
    /^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/u
  );
  await expect(page.getByTestId('cat21-cost-change-coin')).toBeVisible();
}

/**
 * The line of a listing or an accept: what the person gets in sats and in the
 * fixture's dollar price, and no size (they pay nothing).
 */
export async function expectProceedsLine(
  page: Page,
  youGetSats: number,
  /** The button's action, "List for" or "Accept for". */
  approveAction: string
): Promise<void> {
  const youGet = page.getByTestId('cat21-proceeds-you-get');
  await expect(youGet).toHaveText(
    /^You get[ \u00A0][\d \u00A0]+[ \u00A0]sat \(\$[\d,]+\.\d{2}\)$/u,
    {
      timeout: 30_000,
    }
  );
  const [sats, usd] = parseAmount(((await youGet.textContent()) ?? '').slice('You get '.length));
  expect(sats).toBe(youGetSats);
  expect(usd).toBe(usdAtFixturePrice(sats));
  await expect(page.getByTestId('cat21-confirmation-approve')).toHaveText(
    `${approveAction} ${youGetSats.toLocaleString('en-US').replace(/,/gu, ' ')} sat`
  );
  await expect(page.getByTestId('cat21-cost-vsize')).toHaveCount(0);
}

/**
 * Opens the coin list from "Change" beside the coin the cost line pays from
 * (Details opened first when closed), and waits for its rows.
 */
export async function openCoinList(page: Page): Promise<void> {
  const details = page.getByTestId('cat21-cost-details-toggle');
  await details.waitFor({ state: 'visible', timeout: 30_000 });
  if ((await details.getAttribute('aria-expanded')) !== 'true') await details.click();
  await page.getByTestId('cat21-cost-change-coin').click();
  await page.getByTestId('cat21-funding-picker-row').first().waitFor({ state: 'visible' });
}
