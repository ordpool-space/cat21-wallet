import { type Locator, type Page, expect } from '@playwright/test';
import { COST_LINE_LABELS, LEDGER_LABELS } from 'ordpool-sdk/core';

import { getWebTextVariants } from '@leather.io/tokens';

/**
 * The BTC price in the captured ordpool answer the live-net fixture serves
 * (tests/fixtures/live-net/api.ordpool.space-GET-exact-6d1ff313a8b1.json).
 */
const FIXTURE_USD_PER_BTC = 59_273;

/**
 * "1 234 sats ($0.73)" → [1234, 0.73]; the fiat half must be there. The
 * class `[ \u00A0]` accepts the space and the no-break space alike.
 */
function parseAmount(text: string): [number, number] {
  const match = /^([\d \u00A0]+)[ \u00A0]sats?[ \u00A0]\(\$([\d,]+\.\d{2})\)$/u.exec(text.trim());
  if (match == null) throw new Error(`not an amount with fiat: ${text}`);
  return [Number(match[1].replace(/[ \u00A0]/gu, '')), Number(match[2].replace(/,/gu, ''))];
}

/** The dollars `sats` are worth at the fixture's price, in whole cents. */
export function usdAtFixturePrice(sats: number): number {
  return Math.round((sats * FIXTURE_USD_PER_BTC) / 1_000_000) / 100;
}

/**
 * How the wallet writes an amount for a person: "50 000 sats", from 1 000 000 sats on
 * "0.01234567 BTC". Written out here, so the switch of the SDK is checked and not repeated.
 */
function amountText(sats: number): string {
  if (sats >= 1_000_000) return `${(sats / 100_000_000).toFixed(8)} BTC`;
  return `${sats.toLocaleString('en-US').replace(/,/gu, ' ')} sats`;
}

/** One row of the cost line's Details: its test id and the label it reads. */
interface CostPartExpect {
  testId: string;
  label: string;
}

/**
 * One row of the Details table: its sats, and under them their fiat value at
 * the fixture's price. Returns the row's sats.
 */
async function expectLedgerCells(page: Page, testId: string): Promise<number> {
  const satCell = page.getByTestId(testId);
  await expect(satCell).toHaveText(/^[\d \u00A0]+[ \u00A0]sats?$/u);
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
 * the text, not the cell box, stands where the table's box ends; and every
 * sat amount and every fiat amount ends on the same x, so the amounts are
 * right-aligned. A gap kept after the amounts would hold them off the edge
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
            `${c.testId} ends ${(columnRight - c.right).toFixed(1)} px left of the other ${column} amounts`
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
 * Rows whose sats are not on the label's first line, or break across lines
 * themselves (FORM-CONCEPT "Cost line": the label wraps between words, the
 * amount stays whole on its first line). Also says how many labels wrap.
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
      const values = [...row.querySelectorAll('[data-ledger-value="sat"]')];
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
 * Fiat amounts that are not on their own line directly under their sats,
 * flush right with them, in one piece (FORM-CONCEPT "Cost line": below 576 px
 * the fiat amount stands under the sat amount in the same cell).
 */
async function fiatUnderSatViolations(ledger: Locator): Promise<string[]> {
  return ledger.evaluate(el => {
    const range = document.createRange();
    function rects(node: Element): DOMRect[] {
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(r => r.width > 0);
    }
    const out: string[] = [];
    for (const fiat of el.querySelectorAll('[data-ledger-value="fiat"]')) {
      const name = fiat.getAttribute('data-testid') ?? '';
      const sat = fiat.parentElement?.querySelector('[data-ledger-value="sat"]');
      if (sat == null) {
        out.push(`${name} has no sat amount beside it`);
        continue;
      }
      const fiatRects = rects(fiat);
      const satRects = rects(sat);
      if (fiatRects.length === 0 || satRects.length === 0) {
        out.push(`${name} or its sats show no text`);
        continue;
      }
      if (new Set(fiatRects.map(r => Math.round(r.top))).size > 1) {
        out.push(`${name} breaks across lines`);
      }
      const satBottom = Math.max(...satRects.map(r => r.bottom));
      const fiatTop = Math.min(...fiatRects.map(r => r.top));
      if (fiatTop < satBottom - 1) out.push(`${name} is not under its sats`);
      const satRight = Math.max(...satRects.map(r => r.right));
      const fiatRight = Math.max(...fiatRects.map(r => r.right));
      if (Math.abs(satRight - fiatRight) > 0.5) {
        out.push(`${name} ends ${(satRight - fiatRight).toFixed(1)} px off its sats' right edge`);
      }
    }
    return out;
  });
}

/**
 * Where the leftover row sits: the row right after the network fee, its label
 * text starting further right than the fee label's text (a Range on the text,
 * since an indent by padding leaves both boxes on the same column line), its
 * label and amount in the font size and colour of "Paid from".
 */
async function leftoverPlacement(page: Page): Promise<{
  followsFee: boolean;
  indented: boolean;
  small: boolean;
  muted: boolean;
}> {
  return page.getByTestId('cat21-cost-details').evaluate(el => {
    function find(testId: string): Element {
      const found = el.querySelector(`[data-testid="${testId}"]`);
      if (found == null) throw new Error(`${testId} is not in the ledger`);
      return found;
    }
    function textLeft(node: Element): number {
      const range = document.createRange();
      range.selectNodeContents(node);
      const first = [...range.getClientRects()].find(r => r.width > 0);
      if (first == null) throw new Error('a label shows no text');
      return first.left;
    }
    const fee = find('cat21-cost-part-fee-label');
    const leftover = find('cat21-cost-part-leftover-label');
    const amount = find('cat21-cost-part-leftover');
    const paidFrom = getComputedStyle(find('cat21-cost-paid-from-label'));
    const feeRow = fee.closest('[role="row"]');
    const parts = [getComputedStyle(leftover), getComputedStyle(amount)];
    return {
      followsFee: feeRow?.nextElementSibling?.contains(leftover) ?? false,
      indented: textLeft(leftover) > textLeft(fee) + 1,
      small: parts.every(style => style.fontSize === paidFrom.fontSize),
      muted: parts.every(style => style.color === paidFrom.color),
    };
  });
}

/**
 * The fonts Chromium actually draws an element's text with (DevTools
 * `CSS.getPlatformFontsForNode`), sorted: a computed `font-family` cannot show
 * a fallback font picked for glyphs the first family lacks.
 */
async function renderedFonts(page: Page, testId: string): Promise<string> {
  return renderedFontsOf(page.getByTestId(testId));
}

/**
 * `renderedFonts` for any locator: the element is tagged with a value of its
 * own for the DevTools query, which must find exactly that one element. The
 * fonts are those of all text inside the element, its child elements
 * included (observed: a line with a Fira Code span reports both faces).
 */
export async function renderedFontsOf(target: Locator): Promise<string> {
  const page = target.page();
  const tag = `probe-${Math.random().toString(36).slice(2)}`;
  const client = await page.context().newCDPSession(page);
  try {
    await target.evaluate((el, value) => el.setAttribute('data-face-probe', value), tag);
    await client.send('DOM.enable');
    await client.send('CSS.enable');
    const { root } = await client.send('DOM.getDocument', { depth: -1 });
    const { nodeIds } = await client.send('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: `[data-face-probe="${tag}"]`,
    });
    expect(nodeIds, 'the probe tags exactly one element').toHaveLength(1);
    const { fonts } = await client.send('CSS.getPlatformFontsForNode', {
      nodeId: nodeIds[0] ?? 0,
    });
    return fonts
      .map(font => font.familyName)
      .sort()
      .join(', ');
  } finally {
    await client.detach();
    await target.evaluate(el => el.removeAttribute('data-face-probe'));
  }
}

/** What keeps an identifier from its face (FORM-CONCEPT "Identifiers"), or nothing. */
async function identifierFaceViolations(target: Locator): Promise<string[]> {
  const family = await target.evaluate(el => getComputedStyle(el).fontFamily.trim());
  const rendered = await renderedFontsOf(target);
  const violations: string[] = [];
  if (family === 'monospace') violations.push('bare monospace');
  if (!rendered.includes('Fira Code')) violations.push(`drawn in ${rendered}, not Fira Code`);
  return violations;
}

/**
 * An identifier outside the summary rows (a coin's outpoint, a cat's id on
 * the list) drawn in Fira Code. Only the face is checked; size and colour
 * are the element's own. The check names both faults when the element is set
 * to the bare generic family.
 */
export async function expectIdentifierFace(target: Locator): Promise<void> {
  expect(await identifierFaceViolations(target)).toEqual([]);
  await target.evaluate((el: HTMLElement) => {
    el.style.fontFamily = 'monospace';
  });
  const broken = await identifierFaceViolations(target);
  expect(broken).toContain('bare monospace');
  expect(broken.some(v => v.endsWith('not Fira Code'))).toBe(true);
  await target.evaluate((el: HTMLElement) => {
    el.style.fontFamily = '';
  });
}

/** The rows a dialog shows, by face; at least one row in all. */
type ConfirmRows =
  | { identifiers: [string, ...string[]]; amounts: string[] }
  | { identifiers: []; amounts: [string, ...string[]] };

/** The row the "check can fail" probe breaks, and the face it must have. */
function probeRow(rows: ConfirmRows): { row: string; face: 'identifier' | 'amount' } {
  const [identifier] = rows.identifiers;
  if (identifier !== undefined) return { row: identifier, face: 'identifier' };
  const [amount] = rows.amounts;
  if (amount === undefined) throw new Error('a confirm dialog shows at least one row');
  return { row: amount, face: 'amount' };
}

/**
 * The summary rows above the line (FORM-CONCEPT "Three sizes", "Identifiers"):
 * every value at body size; an identifier (an inscription id, an address) drawn
 * in Fira Code, an amount or a cat number (`#0`) in the body face, the face
 * of the intro sentence (body.02 too). No value carries the generic
 * `monospace` family alone, which Chrome draws at 13/16 of an inherited size
 * in whatever face the system has.
 */
export async function expectConfirmRowFaces(page: Page, rows: ConfirmRows): Promise<void> {
  // body.02's size in @leather.io/tokens, in rem, resolved against the root.
  const bodyRem = parseFloat(String(getWebTextVariants()['body.02'].value.fontSize));
  const bodyPx = await page.evaluate(
    rem => `${parseFloat(getComputedStyle(document.documentElement).fontSize) * rem}px`,
    bodyRem
  );
  const bodyFace = await renderedFonts(page, 'cat21-confirmation-intro');
  expect(bodyFace).not.toBe('');
  expect(bodyFace).not.toContain('Fira Code');

  /** What is wrong with one row value's face, or nothing. */
  async function faceViolations(row: string, face: 'identifier' | 'amount'): Promise<string[]> {
    const testId = `cat21-confirmation-row-${row}`;
    const style = await page.getByTestId(testId).evaluate(el => ({
      size: getComputedStyle(el).fontSize,
      family: getComputedStyle(el).fontFamily.trim(),
    }));
    const rendered = await renderedFonts(page, testId);
    const violations: string[] = [];
    if (style.size !== bodyPx) violations.push(`${row}: size ${style.size}, not ${bodyPx}`);
    if (style.family === 'monospace') violations.push(`${row}: bare monospace`);
    if (face === 'identifier' && !rendered.includes('Fira Code')) {
      violations.push(`${row}: drawn in ${rendered}, not Fira Code`);
    }
    if (face === 'amount' && rendered !== bodyFace) {
      violations.push(`${row}: drawn in ${rendered}, not ${bodyFace}`);
    }
    return violations;
  }

  for (const row of rows.identifiers) expect(await faceViolations(row, 'identifier')).toEqual([]);
  for (const row of rows.amounts) expect(await faceViolations(row, 'amount')).toEqual([]);

  // The check can fail: a value set the old way (the bare generic family at
  // an inherited size) is named for its size and its face. It runs on the
  // first identifier row, or on the first amount row where a dialog has none.
  const probe = probeRow(rows);
  const value = page.getByTestId(`cat21-confirmation-row-${probe.row}`);
  await value.evaluate((el: HTMLElement) => {
    el.style.fontFamily = 'monospace';
    el.style.fontSize = 'inherit';
  });
  const broken = await faceViolations(probe.row, probe.face);
  expect(broken.some(v => v.includes(': size '))).toBe(true);
  expect(broken).toContain(`${probe.row}: bare monospace`);
  expect(
    broken.some(v => v.includes(probe.face === 'identifier' ? 'not Fira Code' : `not ${bodyFace}`))
  ).toBe(true);
  await value.evaluate((el: HTMLElement) => {
    el.style.fontFamily = '';
    el.style.fontSize = '';
  });
}

/**
 * The cost line's type sizes (FORM-CONCEPT "Three sizes"): the total, ledger
 * labels and sat amounts in one size, body; the fiat amount under the sats,
 * the vB size, "Details" and "Paid from" in one smaller size, small.
 */
async function ledgerSizes(page: Page): Promise<{ body: string[]; small: string[] }> {
  async function sizeOf(testIds: string[]): Promise<string[]> {
    const sizes = await Promise.all(
      testIds.map(id => page.getByTestId(id).evaluate(el => getComputedStyle(el).fontSize))
    );
    return [...new Set(sizes)];
  }
  return {
    body: await sizeOf(['cat21-cost-part-fee-label', 'cat21-cost-part-fee', 'cat21-cost-you-pay']),
    small: await sizeOf([
      'cat21-cost-part-fee-fiat',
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
 * which add up to the total, each with its label, sats and dollar value, then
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
  // A tipped mint adds ", incl. 500 sats tip to …" after the amount.
  await expect(youPay).toHaveText(
    new RegExp(
      `^${COST_LINE_LABELS.pay}[ \u00A0][\\d \u00A0]+[ \u00A0]sats?[ \u00A0]\\(\\$[\\d,]+\\.\\d{2}\\)(?:, incl\\. .+)?$`,
      'u'
    ),
    {
      timeout: 30_000,
    }
  );
  const youPayText = (await youPay.textContent()) ?? '';
  expect(youPayText).toMatch(new RegExp(`^${COST_LINE_LABELS.pay}[ \u00A0]`, 'u'));
  const [totalSats, totalUsd] = parseAmount(
    youPayText.slice(`${COST_LINE_LABELS.pay} `.length).replace(/, incl\. .+$/u, '')
  );
  expect(totalUsd).toBe(usdAtFixturePrice(totalSats));
  await expect(page.getByTestId('cat21-confirmation-approve')).toHaveText(
    `${approveAction} ${totalSats.toLocaleString('en-US').replace(/,/gu, ' ')} sats`
  );
  await expect(page.getByTestId('cat21-cost-vsize')).toHaveText(/^[1-9][\d \u00A0]*[ \u00A0]vB$/u);

  // Open Details unless it is open already (a pick can leave it open).
  const toggle = page.getByTestId('cat21-cost-details-toggle');
  await expect(toggle).toHaveText(COST_LINE_LABELS.details);
  await expect(page.getByRole('button', { name: COST_LINE_LABELS.payDetailsAria })).toHaveAttribute(
    'data-testid',
    'cat21-cost-details-toggle'
  );
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.getByTestId('cat21-cost-details')).toBeVisible();
  await expect(page.getByRole('table', { name: COST_LINE_LABELS.payDetailsAria })).toBeVisible();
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
    // Part of the network fee, not a row of its own (FORM-CONCEPT "Cost
    // line"): the row right after the fee, its label text indented, small and
    // muted like "Paid from".
    expect(await leftoverPlacement(page)).toEqual({
      followsFee: true,
      indented: true,
      small: true,
      muted: true,
    });
    // The placement check can fail: without its indent the label is named.
    const leftoverLabel = page.getByTestId('cat21-cost-part-leftover-label');
    await leftoverLabel.evaluate((el: HTMLElement) => {
      el.style.paddingLeft = '0';
    });
    expect((await leftoverPlacement(page)).indented).toBe(false);
    await leftoverLabel.evaluate((el: HTMLElement) => {
      el.style.paddingLeft = '';
    });
    // ... and when its amount is in the body size.
    const leftoverAmount = page.getByTestId('cat21-cost-part-leftover');
    const bodySize = await page
      .getByTestId('cat21-cost-part-fee')
      .evaluate(el => getComputedStyle(el).fontSize);
    await leftoverAmount.evaluate((el: HTMLElement, size: string) => {
      el.style.fontSize = size;
    }, bodySize);
    expect((await leftoverPlacement(page)).small).toBe(false);
    await leftoverAmount.evaluate((el: HTMLElement) => {
      el.style.fontSize = '';
    });
  }
  await expect(page.getByTestId('cat21-cost-paid-from-label')).toHaveText(LEDGER_LABELS.paidFrom);
  await expect(page.getByTestId('cat21-cost-paid-from')).toHaveText(
    /^[0-9a-f]{8}…[0-9a-f]{8}:\d+$/u
  );

  const sizes = await ledgerSizes(page);
  expect(sizes.body).toHaveLength(1);
  expect(sizes.small).toHaveLength(1);
  expect(parseFloat(sizes.small[0])).toBeLessThan(parseFloat(sizes.body[0]));
  // One element, one font: the sats and the fiat value draw with the font of
  // their label.
  // The outpoint is an identifier: Fira Code, like the rows above the line.
  expect(await renderedFonts(page, 'cat21-cost-paid-from'), 'outpoint face').toContain('Fira Code');
  const labelFont = await renderedFonts(page, 'cat21-cost-part-fee-label');
  expect(labelFont).not.toBe('');
  expect(await renderedFonts(page, 'cat21-cost-part-fee'), 'sat amount font').toBe(labelFont);
  const fiatCell = page.getByTestId('cat21-cost-part-fee-fiat');
  expect(await renderedFonts(page, 'cat21-cost-part-fee-fiat'), 'fiat amount font').toBe(labelFont);
  // The font check can fail: a fiat value in another family is named.
  await fiatCell.evaluate((el: HTMLElement) => {
    el.style.fontFamily = 'monospace';
  });
  expect(await renderedFonts(page, 'cat21-cost-part-fee-fiat')).not.toBe(labelFont);
  await fiatCell.evaluate((el: HTMLElement) => {
    el.style.fontFamily = '';
  });
  // The size check can fail: one ledger label in another size is named.
  const feeLabel = page.getByTestId('cat21-cost-part-fee-label');
  await feeLabel.evaluate((el: HTMLElement, small: string) => {
    el.style.fontSize = small;
  }, sizes.small[0]);
  expect((await ledgerSizes(page)).body).toHaveLength(2);
  await feeLabel.evaluate((el: HTMLElement) => {
    el.style.fontSize = '';
  });

  // The numbers end on the table's right edge, every amount right-aligned;
  // the check turns red when they stop 4 px short or one amount leaves the
  // others' edge.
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
  // The alignment check can fail: the sat amount with the narrowest text,
  // moved to its cell's left, leaves the other sat amounts' edge. It must be
  // narrower than the widest, or moving it shows nothing.
  const satCells = ledger.locator('[data-ledger-value="sat"]');
  const widths = await satCells.evaluateAll(cells =>
    cells.map(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getBoundingClientRect().width;
    })
  );
  const narrowest = widths.indexOf(Math.min(...widths));
  expect(
    Math.max(...widths) - widths[narrowest],
    'a sat amount narrower than the widest'
  ).toBeGreaterThan(1);
  const narrowSat = satCells.nth(narrowest);
  await narrowSat.evaluate((el: HTMLElement) => {
    el.style.alignSelf = 'flex-start';
  });
  expect(await ledgerTextEdgeViolations(ledger)).toContainEqual(
    expect.stringContaining('left of the other sat amounts')
  );
  await narrowSat.evaluate((el: HTMLElement) => {
    el.style.alignSelf = '';
  });
  // Each fiat amount on its own line under its sats, flush right; the check
  // turns red when the fiat amount stands beside the sats.
  expect(await fiatUnderSatViolations(ledger)).toEqual([]);
  const feeAmount = page.getByTestId('cat21-cost-part-fee').locator('xpath=..');
  await feeAmount.evaluate((el: HTMLElement) => {
    el.style.flexDirection = 'row';
  });
  expect(await fiatUnderSatViolations(ledger)).toContainEqual(
    expect.stringContaining('cat21-cost-part-fee-fiat is not under its sats')
  );
  await feeAmount.evaluate((el: HTMLElement) => {
    el.style.flexDirection = '';
  });
  // ... and when the fiat value under the sats leaves their right edge.
  const feeFiat = page.getByTestId('cat21-cost-part-fee-fiat');
  await feeFiat.evaluate((el: HTMLElement) => {
    el.style.alignSelf = 'flex-start';
  });
  expect(await fiatUnderSatViolations(ledger)).toContainEqual(
    expect.stringContaining('cat21-cost-part-fee-fiat ends')
  );
  await feeFiat.evaluate((el: HTMLElement) => {
    el.style.alignSelf = '';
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
  // In a column of 200 px a label wraps between words; the sats stay whole
  // on its first line with the fiat value under them, and the numbers still
  // end on the right edge.
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '200px';
  });
  const narrow = await wrappedRowViolations(ledger);
  expect(narrow.violations).toEqual([]);
  expect(narrow.wrappedLabels).toBeGreaterThan(0);
  expect(await fiatUnderSatViolations(ledger)).toEqual([]);
  expect(await ledgerTextEdgeViolations(ledger)).toEqual([]);
  expect(await clippedLabels(ledger)).toEqual([]);
  // The first-line check can fail: sats shifted down by a line leave the
  // label's first line.
  const feeSats = page.getByTestId('cat21-cost-part-fee');
  await feeSats.evaluate((el: HTMLElement) => {
    el.style.position = 'relative';
    el.style.top = '30px';
  });
  expect((await wrappedRowViolations(ledger)).violations).toContainEqual(
    expect.stringContaining("cat21-cost-part-fee is not on its label's first line")
  );
  await feeSats.evaluate((el: HTMLElement) => {
    el.style.position = '';
    el.style.top = '';
  });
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
  await expect(page.getByTestId('cat21-cost-change-coin')).toHaveText(COST_LINE_LABELS.changeCoin);
}

/**
 * The line of an ask or an accept: what the person receives in the unit of its size and in
 * the fixture's dollar price, and no size (they pay nothing).
 */
export async function expectProceedsLine(
  page: Page,
  youReceiveSats: number,
  /** The button's action, "List for" or "Accept for". */
  approveAction: string
): Promise<void> {
  const amount = amountText(youReceiveSats);
  const usd = usdAtFixturePrice(youReceiveSats).toLocaleString('en-US', {
    minimumFractionDigits: 2,
  });
  await expect(page.getByTestId('cat21-proceeds-you-receive')).toHaveText(
    `${COST_LINE_LABELS.receive} ${amount} ($${usd})`,
    { timeout: 30_000 }
  );
  await expect(page.getByTestId('cat21-confirmation-approve')).toHaveText(
    `${approveAction} ${amount}`
  );
  await expect(page.getByTestId('cat21-cost-vsize')).toHaveCount(0);
}

/**
 * The Details table of an ask or an accept: the SDK's rows,
 * `LEDGER_LABELS.price` with the price, then `LEDGER_LABELS.catSatsBack` with
 * the seller coin's sats, each with its fiat value; the
 * numbers on the table's right edge (red when they stop 4 px short), the fiat
 * value under the sats, and the label wrapping between words in a 200 px
 * column with the sats whole on its first line.
 */
export async function expectProceedsDetails(
  page: Page,
  priceSats: number,
  catSats: number
): Promise<void> {
  const toggle = page.getByTestId('cat21-proceeds-details-toggle');
  await expect(toggle).toHaveText(COST_LINE_LABELS.details);
  await expect(
    page.getByRole('button', { name: COST_LINE_LABELS.receiveDetailsAria })
  ).toHaveAttribute('data-testid', 'cat21-proceeds-details-toggle');
  await toggle.click();
  await expect(
    page.getByRole('table', { name: COST_LINE_LABELS.receiveDetailsAria })
  ).toBeVisible();
  await expect(page.getByTestId('cat21-proceeds-price-label')).toHaveText(LEDGER_LABELS.price);
  expect(await expectLedgerCells(page, 'cat21-proceeds-price')).toBe(priceSats);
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
  expect(await fiatUnderSatViolations(ledger)).toEqual([]);
  expect(await clippedLabels(ledger)).toEqual([]);
  await ledger.evaluate((el: HTMLElement) => {
    el.style.width = '200px';
  });
  const narrow = await wrappedRowViolations(ledger);
  expect(narrow.violations).toEqual([]);
  expect(narrow.wrappedLabels).toBe(1);
  expect(await fiatUnderSatViolations(ledger)).toEqual([]);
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
