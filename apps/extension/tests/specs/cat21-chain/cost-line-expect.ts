import { type Locator, type Page, expect } from '@playwright/test';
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
 * One row of the Details table: the sat cell, and the fiat cell at the
 * fixture's price. Returns the row's sats.
 */
async function expectLedgerCells(page: Page, testId: string): Promise<number> {
  const satCell = page.getByTestId(testId);
  await expect(satCell).toHaveText(/^[\d \u00A0]+[ \u00A0]sat$/u);
  const sats = Number(((await satCell.textContent()) ?? '').replace(/[^\d]/gu, ''));
  const fiatCell = page.getByTestId(`${testId}-fiat`);
  await expect(fiatCell).toHaveText(/^\$[\d,]+\.\d{2}$/u);
  const usd = Number(((await fiatCell.textContent()) ?? '').replace(/[$,]/gu, ''));
  expect(usd).toBe(usdAtFixturePrice(sats));
  return sats;
}

/**
 * The table's numbers end on its right edge (HQ FORM-CONCEPT.md, "One right
 * edge"): the rightmost glyph of its value cells, measured with a Range on
 * the text, not the cell box, stands where the table's box ends; and within
 * each column (sat, fiat) every number ends on the same x, so each column is
 * right-aligned. An empty fiat column would hold the numbers off the edge
 * while every box still lines up, which only the text measurement sees. The
 * "Paid from" row has no value cells; its "Change" link ends on the edge
 * either way.
 */
async function ledgerTextEdgeViolations(ledger: Locator): Promise<string[]> {
  return ledger.evaluate(el => {
    const edge = el.getBoundingClientRect().right;
    const range = document.createRange();
    const out: string[] = [];
    let right = -Infinity;
    let owner = '';
    const columns = new Map<string, { testId: string; right: number }[]>();
    for (const cell of el.querySelectorAll('[data-ledger-value]')) {
      if (!(cell.textContent ?? '').trim()) continue;
      range.selectNodeContents(cell);
      const rects = [...range.getClientRects()].filter(r => r.width > 0);
      if (rects.length === 0) continue;
      const cellRight = Math.max(...rects.map(r => r.right));
      const testId = cell.getAttribute('data-testid') ?? '';
      const column = cell.getAttribute('data-ledger-value') ?? '';
      columns.set(column, [...(columns.get(column) ?? []), { testId, right: cellRight }]);
      if (cellRight > right) {
        right = cellRight;
        owner = testId;
      }
    }
    if (right === -Infinity) return ['the ledger shows no number'];
    const off = edge - right;
    if (Math.abs(off) > 0.5) {
      out.push(
        `the ledger's numbers end ${off.toFixed(1)} px before its right edge (rightmost: ${owner})`
      );
    }
    for (const [column, cells] of columns) {
      const columnRight = Math.max(...cells.map(c => c.right));
      for (const c of cells) {
        if (columnRight - c.right > 0.5) {
          out.push(
            `${c.testId} ends ${(columnRight - c.right).toFixed(1)} px left of the ${column} column's edge`
          );
        }
      }
    }
    return out;
  });
}

/**
 * Where "Paid from" puts the outpoint and "Change": the unit's right edge
 * against the table's, and whether it sits on a line below the label.
 */
async function paidFromPlacement(page: Page): Promise<{ rightOff: number; wrapped: boolean }> {
  const ledger = await page.getByTestId('cat21-cost-details').boundingBox();
  const label = await page.getByTestId('cat21-cost-paid-from-label').boundingBox();
  const unit = await page.getByTestId('cat21-cost-paid-from-unit').boundingBox();
  if (ledger == null || label == null || unit == null)
    throw new Error('Paid from is not on screen');
  return {
    rightOff: Math.abs(unit.x + unit.width - (ledger.x + ledger.width)),
    wrapped: unit.y >= label.y + label.height,
  };
}

/**
 * Rows whose amounts are not on the label's first line, or break across
 * lines themselves (FORM-CONCEPT "Cost line": the label wraps between words,
 * the amounts stay whole on its first line). Also says how many labels wrap.
 */
async function wrappedRowViolations(
  ledger: Locator
): Promise<{ violations: string[]; wrappedLabels: number }> {
  return ledger.evaluate(el => {
    const range = document.createRange();
    function lineTops(node: Element): number[] {
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top));
    }
    const violations: string[] = [];
    let wrappedLabels = 0;
    for (const row of el.querySelectorAll('[role="row"]')) {
      const label = row.querySelector('[data-testid$="-label"]');
      const values = [...row.querySelectorAll('[data-ledger-value]')];
      if (label == null || values.length === 0) continue;
      const labelTops = [...new Set(lineTops(label))];
      if (labelTops.length > 1) wrappedLabels += 1;
      const firstLine = Math.min(...labelTops);
      for (const value of values) {
        const tops = [...new Set(lineTops(value))];
        const name = value.getAttribute('data-testid') ?? '';
        if (tops.length > 1) violations.push(`${name} breaks across lines`);
        else if (Math.abs(tops[0] - firstLine) > 1) {
          violations.push(`${name} is not on its label's first line`);
        }
      }
    }
    return { violations, wrappedLabels };
  });
}

/**
 * The cost line's type sizes (FORM-CONCEPT "Three sizes"): the total, ledger
 * labels and values in one size, body; the vB size, "Details" and "Paid from"
 * in one smaller size, small.
 */
async function ledgerSizes(page: Page): Promise<{ body: string[]; small: string[] }> {
  async function sizeOf(testIds: string[]): Promise<string[]> {
    const sizes = await Promise.all(
      testIds.map(id => page.getByTestId(id).evaluate(el => getComputedStyle(el).fontSize))
    );
    return [...new Set(sizes)];
  }
  return {
    body: await sizeOf([
      'cat21-cost-part-fee-label',
      'cat21-cost-part-fee',
      'cat21-cost-part-fee-fiat',
      'cat21-cost-you-pay',
    ]),
    small: await sizeOf([
      'cat21-cost-vsize',
      'cat21-cost-details-toggle',
      'cat21-cost-paid-from-label',
      'cat21-cost-change-coin',
    ]),
  };
}

/** The labels of the table whose text does not fit their cell. */
async function clippedLabels(ledger: Locator): Promise<string[]> {
  return ledger.evaluate(el =>
    [...el.querySelectorAll('[data-testid$="-label"]')]
      .filter(cell => cell.scrollWidth > cell.clientWidth)
      .map(cell => cell.getAttribute('data-testid') ?? '')
  );
}

/**
 * The cost line of a funded dialog: what the person pays in sats and in the
 * fixture's dollar price, the size, and behind Details a table: the parts,
 * which add up to the total, each with its label, sat and dollar cell, then
 * the change, or with no change output the leftover to the miners, and the
 * coin it is paid from under the SDK's ledger labels, the numbers ending on
 * the table's right edge.
 */
export async function expectCostLine(
  page: Page,
  parts: CostPartExpect[],
  /** The button's action, e.g. "Mint for"; it names the total too. */
  approveAction: string
): Promise<void> {
  // The fiat half appears once the price has loaded; wait for it, not only
  // for the line.
  const youPay = page.getByTestId('cat21-cost-you-pay');
  // A tipped mint adds ", incl. 500 sat tip to …" after the amount.
  await expect(youPay).toHaveText(
    /^You pay[ \u00A0][\d \u00A0]+[ \u00A0]sat \(\$[\d,]+\.\d{2}\)(?:, incl\. .+)?$/u,
    {
      timeout: 30_000,
    }
  );
  const youPayText = (await youPay.textContent()) ?? '';
  expect(youPayText).toMatch(/^You pay[ \u00A0]/u);
  const [totalSats, totalUsd] = parseAmount(
    youPayText.slice('You pay '.length).replace(/, incl\. .+$/u, '')
  );
  expect(totalUsd).toBe(usdAtFixturePrice(totalSats));
  await expect(page.getByTestId('cat21-confirmation-approve')).toHaveText(
    `${approveAction} ${totalSats.toLocaleString('en-US').replace(/,/gu, ' ')} sat`
  );
  await expect(page.getByTestId('cat21-cost-vsize')).toHaveText(/^[1-9][\d \u00A0]*[ \u00A0]vB$/u);

  await page.getByTestId('cat21-cost-details-toggle').click();
  let sum = 0;
  for (const { testId, label } of parts) {
    await expect(page.getByTestId(`${testId}-label`)).toHaveText(label);
    const sats = await expectLedgerCells(page, testId);
    sum += sats;
  }
  expect(sum).toBe(totalSats);
  // What happens to the rest of the coin: change back, or with no change
  // output the leftover the miners keep, which is part of the fee.
  if ((await page.getByTestId('cat21-cost-part-change').count()) > 0) {
    await expect(page.getByTestId('cat21-cost-part-change-label')).toHaveText(LEDGER_LABELS.change);
    await expectLedgerCells(page, 'cat21-cost-part-change');
  } else {
    await expect(page.getByTestId('cat21-cost-part-leftover-label')).toHaveText(
      LEDGER_LABELS.leftoverToMiners
    );
    await expectLedgerCells(page, 'cat21-cost-part-leftover');
  }
  await expect(page.getByTestId('cat21-cost-paid-from-label')).toHaveText(LEDGER_LABELS.paidFrom);
  await expect(page.getByTestId('cat21-cost-paid-from')).toHaveText(
    /^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/u
  );

  const sizes = await ledgerSizes(page);
  expect(sizes.body).toHaveLength(1);
  expect(sizes.small).toHaveLength(1);
  expect(parseFloat(sizes.small[0])).toBeLessThan(parseFloat(sizes.body[0]));
  // The size check can fail: one ledger label in another size is named.
  const feeLabel = page.getByTestId('cat21-cost-part-fee-label');
  await feeLabel.evaluate((el: HTMLElement, small: string) => {
    el.style.fontSize = small;
  }, sizes.small[0]);
  expect((await ledgerSizes(page)).body).toHaveLength(2);
  await feeLabel.evaluate((el: HTMLElement) => {
    el.style.fontSize = '';
  });

  // The numbers end on the table's right edge, each column right-aligned;
  // the check turns red when they stop 4 px short or one number leaves its
  // column's edge.
  const ledger = page.getByTestId('cat21-cost-details');
  expect(await ledgerTextEdgeViolations(ledger)).toEqual([]);
  await ledger.evaluate((el: HTMLElement) => {
    el.style.paddingRight = '4px';
  });
  expect(await ledgerTextEdgeViolations(ledger)).toContainEqual(
    expect.stringContaining('end 4.0 px before its right edge')
  );
  await ledger.evaluate((el: HTMLElement) => {
    el.style.paddingRight = '';
  });
  const firstSat = ledger.locator('[data-ledger-value="sat"]').first();
  await firstSat.evaluate((el: HTMLElement) => {
    el.style.textAlign = 'left';
  });
  expect(await ledgerTextEdgeViolations(ledger)).toContainEqual(
    expect.stringContaining("left of the sat column's edge")
  );
  await firstSat.evaluate((el: HTMLElement) => {
    el.style.textAlign = '';
  });
  // "Paid from" on one line, the outpoint and "Change" on the right edge.
  const oneLine = await paidFromPlacement(page);
  expect(oneLine.wrapped).toBe(false);
  expect(oneLine.rightOff).toBeLessThanOrEqual(0.5);
  expect((await wrappedRowViolations(ledger)).violations).toEqual([]);
  // A column too narrow for that line, yet wider than the outpoint and
  // "Change" by half the label: they move below as one unit, on the right
  // edge, so a unit left behind on the left would stand that far off.
  const labelBox = await page.getByTestId('cat21-cost-paid-from-label').boundingBox();
  const unitBox = await page.getByTestId('cat21-cost-paid-from-unit').boundingBox();
  if (labelBox == null || unitBox == null) throw new Error('Paid from is not on screen');
  const paidFromWidth = Math.ceil(unitBox.width + labelBox.width / 2);
  await ledger.evaluate((el: HTMLElement, width: number) => {
    el.style.width = `${width}px`;
  }, paidFromWidth);
  const wrapped = await paidFromPlacement(page);
  expect(wrapped.wrapped).toBe(true);
  expect(wrapped.rightOff).toBeLessThanOrEqual(0.5);
  // In a column of 200 px a label wraps between words; the amounts stay
  // whole on its first line, and the numbers still end on the right edge.
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '200px';
  });
  const narrow = await wrappedRowViolations(ledger);
  expect(narrow.violations).toEqual([]);
  expect(narrow.wrappedLabels).toBeGreaterThan(0);
  expect(await ledgerTextEdgeViolations(ledger)).toEqual([]);
  expect(await clippedLabels(ledger)).toEqual([]);
  // The wrap check can fail: labels held on one line wrap nowhere and stick
  // out of their cells.
  const labels = ledger.locator('[role="row"] [data-testid$="-label"]');
  await labels.evaluateAll((els: HTMLElement[]) => {
    for (const el of els) el.style.whiteSpace = 'nowrap';
  });
  expect((await wrappedRowViolations(ledger)).wrappedLabels).toBe(0);
  expect(await clippedLabels(ledger)).not.toEqual([]);
  await labels.evaluateAll((els: HTMLElement[]) => {
    for (const el of els) el.style.whiteSpace = '';
  });
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '';
  });
  expect(await clippedLabels(ledger)).toEqual([]);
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
 * The Details table of a listing or an accept: one row,
 * `LEDGER_LABELS.catSatsBack`, with the cat's sats and their fiat value, the
 * numbers on the table's right edge (red when they stop 4 px short), and the
 * label wrapping between words in a 200 px column with the amounts whole on
 * its first line.
 */
export async function expectProceedsDetails(page: Page, catSats: number): Promise<void> {
  await page.getByTestId('cat21-proceeds-details-toggle').click();
  await expect(page.getByTestId('cat21-proceeds-cat-sats-label')).toHaveText(
    LEDGER_LABELS.catSatsBack
  );
  expect(await expectLedgerCells(page, 'cat21-proceeds-cat-sats')).toBe(catSats);
  const ledger = page.getByTestId('cat21-proceeds-details');
  expect(await ledgerTextEdgeViolations(ledger)).toEqual([]);
  await ledger.evaluate((el: HTMLElement) => {
    el.style.paddingRight = '4px';
  });
  expect(await ledgerTextEdgeViolations(ledger)).toContainEqual(
    expect.stringContaining('end 4.0 px before its right edge')
  );
  await ledger.evaluate((el: HTMLElement) => {
    el.style.paddingRight = '';
  });
  expect((await wrappedRowViolations(ledger)).violations).toEqual([]);
  expect(await clippedLabels(ledger)).toEqual([]);
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '200px';
  });
  const narrow = await wrappedRowViolations(ledger);
  expect(narrow.violations).toEqual([]);
  expect(narrow.wrappedLabels).toBe(1);
  expect(await ledgerTextEdgeViolations(ledger)).toEqual([]);
  expect(await clippedLabels(ledger)).toEqual([]);
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '';
  });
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
