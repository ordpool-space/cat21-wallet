// @vitest-environment jsdom
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConsentDialog } from '@tests/unit/cat21-consent-dialog';
import {
  Network,
  acceptConsentContext,
  cat21OrdKeyOfCat,
  catUtxoConsentRequest,
  catUtxoStayInfo,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
  readCatUtxoForAccept,
  toPaymentAddress,
} from 'ordpool-sdk/core';
import { builtCoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Cat21AcceptBidIntent } from '@background/cat21/types';

import { type ConsentOutlook, readConfirmableCatUnit } from './cat21-cat-unit.model';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * Rare sats on a cat's coin, in the dialog of an accepted bid: one that leaves is
 * named and needs a tick, one that stays is told in a line without one.
 *
 * The coin is read through the SDK's own reader (`inspectCatUtxoViaOrd`) over the
 * answers the SDK builds from its captured ones (`builtCoinAnswers`), with the sats of
 * the coin set: a block's first sat is uncommon. What leaves and what stays is the
 * SDK's, for the bid's own outputs.
 */
const ORD_BASE = 'https://ord.example';
const CAT21_ORD_BASE = 'https://cat21-ord.example';
const ESPLORA_BASE = 'https://electrs.example';
const TXID = '5a'.repeat(32);
const OUTPOINT = `${TXID}:0`;
const CAT_ID = parseCatId('c1'.repeat(32));
const INSCRIPTION_ID = normalizeInscriptionId(`${'d3'.repeat(32)}i0`);
const VALUE = 2_000;
const BLOCK_SATS = 5_000_000_000;

const SELLER_ORDINALS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const SELLER_PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const BUYER = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';

/** The one uncommon sat, block 9's first, 600 sats into the coin. */
const ONE_RARE_SAT: [number, number][] = [[9 * BLOCK_SATS - 600, 9 * BLOCK_SATS + VALUE - 600]];
/** The first sats of `count` blocks, one after the other, 500 sats into the coin. */
function firstSatsOf(count: number): [number, number][] {
  return [
    [BLOCK_SATS + 100, BLOCK_SATS + 600],
    ...Array.from({ length: count }, (_, i): [number, number] => {
      const sat = (i + 2) * BLOCK_SATS;
      return [sat, sat + 1];
    }),
    [BLOCK_SATS + 1_000, BLOCK_SATS + 1_000 + VALUE - 500 - count],
  ];
}

interface Coin {
  satRanges: [number, number][];
  inscriptions?: { id: string; offset: number }[];
  runes?: Record<string, { amount: number; divisibility: number; symbol: string | null }>;
}

function portOf({ satRanges, inscriptions, runes }: Coin) {
  const answers = builtCoinAnswers({
    outpoint: OUTPOINT,
    value: VALUE,
    inscriptions,
    cats: [{ key: cat21OrdKeyOfCat(CAT_ID), number: 9, offset: 0 }],
  });
  const routes = routesForCoinAnswers(
    {
      ...answers,
      ord: { ...answers.ord, sat_ranges: satRanges, ...(runes ? { runes } : {}) },
      cat21Ord: { ...answers.cat21Ord, sat_ranges: satRanges },
    },
    { ordApiUrl: ORD_BASE, cat21OrdApiUrl: CAT21_ORD_BASE, esploraApiUrl: ESPLORA_BASE }
  );
  vi.stubGlobal('fetch', (url: string) =>
    Promise.resolve(
      url in routes ? Response.json(routes[url]) : new Response('not found', { status: 404 })
    )
  );
  return {
    inspectCatUtxo: (outpoint: string) =>
      inspectCatUtxoViaOrd(outpoint, {
        ordApiUrl: ORD_BASE,
        cat21OrdApiUrl: CAT21_ORD_BASE,
        esploraApiUrl: ESPLORA_BASE,
        contentScan: { network: Network.Regtest, rarePalindromes: 'off' },
      }),
  };
}

/** A bid whose first output, the buyer's, takes `buyerSats` of the seller's coin. */
function bidPsbt(buyerSats: number): Uint8Array {
  function scriptOf(address: string) {
    return btc.OutScript.encode(btc.Address(btc.NETWORK).decode(address));
  }
  const bid = new btc.Transaction({ lockTime: 21 });
  bid.addInput({
    txid: TXID,
    index: 0,
    witnessUtxo: { script: scriptOf(SELLER_ORDINALS), amount: BigInt(VALUE) },
  });
  bid.addInput({
    txid: 'ab'.repeat(32),
    index: 1,
    witnessUtxo: { script: scriptOf(BUYER), amount: 200_000n },
  });
  bid.addOutputAddress(BUYER, BigInt(buyerSats), btc.NETWORK);
  bid.addOutputAddress(SELLER_PAYMENT, 100_000n, btc.NETWORK);
  return bid.toPSBT();
}

/** The dialog of a bid for the coin, with what the SDK says leaves and stays. */
async function openDialog(coin: Coin, options: { buyerSats?: number; isUnknown?: true } = {}) {
  const port = portOf(coin);
  const names = { catIds: [CAT_ID], inscriptionIds: [] };
  const state = await readConfirmableCatUnit(port, OUTPOINT, { names });
  const read = await readCatUtxoForAccept(port, OUTPOINT, names);
  if (!read.leaving) throw new Error('expected a coin that asks for a confirmation');
  const psbt = bidPsbt(options.buyerSats ?? VALUE);
  const context = acceptConsentContext({
    network: Network.Mainnet,
    ordinalsAddress: SELLER_ORDINALS,
    expectedSellerPaymentAddress: toPaymentAddress(SELLER_PAYMENT),
    bidPsbt: psbt,
    expectedSellerUtxo: { txid: TXID, vout: 0 },
  });
  const request = catUtxoConsentRequest(read.leaving, read.content, context);
  if (request === 'underivable') throw new Error('expected a derivable request');
  const outlook: ConsentOutlook = options.isUnknown
    ? { status: 'unknown' }
    : { status: 'known', request, stays: catUtxoStayInfo(read.content, context) };
  const intent: Cat21AcceptBidIntent = {
    bidPsbt: hex.encode(psbt),
    expectedCatId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 98_000,
    expectedSellerUtxo: { txid: TXID, vout: 0 },
    mode: 'manual',
  };
  const onApprove = vi.fn();
  render(<ConsentDialog intent={intent} state={state} outlook={outlook} onApprove={onApprove} />);
  return onApprove;
}

function textsOf(testId: string) {
  return screen.queryAllByTestId(testId).map(element => element.textContent);
}
function isApproveHeld() {
  return screen.getByTestId('cat21-confirmation-approve').hasAttribute('disabled');
}
const BOX = 'cat21-asset-consent-checkbox';
function goesToBuyer(what: string) {
  return keepNumbersOnOneLine(`I know that ${what} (${BUYER}).`);
}
/** What is ticked for more rare sats than the scan lists. */
const MORE_THAN_LISTED_GO = goesToBuyer(
  'this coin carries more than 1 000 rare sats, and whatever of them leaves goes to the buyer'
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('what the dialog lists on a coin that needs a confirmation', () => {
  it('the cat, an inscription, a rune and a rare sat on one coin: every one of them', async () => {
    const onApprove = await openDialog({
      satRanges: ONE_RARE_SAT,
      inscriptions: [{ id: INSCRIPTION_ID, offset: 0 }],
      runes: { 'UNCOMMON•GOODS': { amount: 2500, divisibility: 0, symbol: null } },
    });
    expect(textsOf('cat21-cat-unit-item')).toEqual([
      'Cat #9',
      `inscription ${INSCRIPTION_ID}`,
      'Rune UNCOMMON•GOODS 2500\u00a0¤',
      keepNumbersOnOneLine('Uncommon sat from block 9'),
    ]);
    const statements = textsOf('cat21-asset-consent-statement').join(' ');
    for (const name of [
      'Inscription d3d3d3d3…d3d3d3i0',
      'UNCOMMON•GOODS',
      keepNumbersOnOneLine('uncommon sat from block 9'),
    ]) {
      expect(statements).toContain(name);
    }
    expect(textsOf('cat21-asset-consent-count-row')).toEqual([`Inscription ${INSCRIPTION_ID}`]);
    expect(isApproveHeld()).toBe(true);
    fireEvent.click(screen.getByTestId('cat21-confirmation-approve'));
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });

  it('more rare sats than anyone reads by name: one counted line with the list behind it', async () => {
    await openDialog({ satRanges: firstSatsOf(12) });
    expect(textsOf('cat21-cat-unit-item')).toEqual(['Cat #9']);
    expect(textsOf('cat21-cat-unit-count')).toEqual([
      expect.stringContaining(keepNumbersOnOneLine('12 rare sats')),
    ]);
    expect(textsOf('cat21-asset-consent-statement')).toEqual([
      goesToBuyer('12 rare sats on this coin go to the buyer'),
    ]);
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });

  it('as many rare sats as the scan lists: the box counts all of them', async () => {
    await openDialog({ satRanges: firstSatsOf(1_000) });
    expect(textsOf('cat21-cat-unit-count-label')).toEqual([
      keepNumbersOnOneLine('1 000 rare sats'),
    ]);
    expect(textsOf('cat21-asset-consent-statement')).toEqual([
      goesToBuyer('1 000 rare sats on this coin go to the buyer'),
    ]);
    expect(isApproveHeld()).toBe(true);
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });

  it.each([1_001, 1_100])(
    '%i rare sats, more than the scan lists: "more than N rare sats", and the box says so',
    async count => {
      const onApprove = await openDialog({ satRanges: firstSatsOf(count) });
      expect(screen.getByTestId('cat21-cat-unit-confirm').textContent).toContain(
        keepNumbersOnOneLine(
          'This coin also carries more than 1 000 rare sats. Moving it would move them too.'
        )
      );
      expect(textsOf('cat21-cat-unit-count')).toEqual([
        expect.stringContaining(keepNumbersOnOneLine('More than 1 000 rare sats')),
      ]);
      expect(document.body.textContent).not.toContain('could not be read');
      expect(textsOf('cat21-asset-consent-statement')).toEqual([MORE_THAN_LISTED_GO]);
      expect(screen.getAllByTestId('cat21-asset-consent-count-row')).toHaveLength(1_000);
      expect(screen.getByTestId(BOX)).toHaveProperty('checked', false);
      expect(isApproveHeld()).toBe(true);
      fireEvent.click(screen.getByTestId('cat21-confirmation-approve'));
      expect(onApprove).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId(BOX));
      expect(isApproveHeld()).toBe(false);
      fireEvent.click(screen.getByTestId(BOX));
      expect(isApproveHeld()).toBe(true);
    }
  );

  it('more rare sats than the scan lists beside an inscription: each has its own statement', async () => {
    await openDialog({
      satRanges: firstSatsOf(1_001),
      inscriptions: [{ id: INSCRIPTION_ID, offset: 0 }],
    });
    expect(textsOf('cat21-asset-consent-statement')).toEqual([
      goesToBuyer('Inscription d3d3d3d3…d3d3d3i0 goes to the buyer'),
      MORE_THAN_LISTED_GO,
    ]);
    expect(textsOf('cat21-asset-consent-count-row')[0]).toBe(`Inscription ${INSCRIPTION_ID}`);
    expect(screen.getAllByTestId(BOX)).toHaveLength(1);
    expect(isApproveHeld()).toBe(true);
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });

  it('more rare sats than the scan lists, and a part of the coin stays with the seller: whatever leaves goes to the buyer', async () => {
    await openDialog({ satRanges: firstSatsOf(1_100) }, { buyerSats: 546 });
    expect(textsOf('cat21-asset-consent-statement')).toEqual([MORE_THAN_LISTED_GO]);
    // Which of them stay is not known, so none is told as staying.
    expect(textsOf('cat21-cat-unit-stays-line')).toEqual([]);
    expect(isApproveHeld()).toBe(true);
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });

  it('more rare sats than the scan lists beside a rune: the box names both', async () => {
    await openDialog({
      satRanges: firstSatsOf(1_001),
      runes: { 'UNCOMMON•GOODS': { amount: 2500, divisibility: 0, symbol: null } },
    });
    const statements = textsOf('cat21-asset-consent-statement');
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('UNCOMMON•GOODS');
    expect(statements[1]).toBe(MORE_THAN_LISTED_GO);
    expect(isApproveHeld()).toBe(true);
    fireEvent.click(screen.getByTestId(BOX));
    expect(isApproveHeld()).toBe(false);
  });
});

describe('a rare sat that stays with the wallet', () => {
  it('is told in the line of the SDK, without a box, and Approve is live', async () => {
    const onApprove = await openDialog({ satRanges: ONE_RARE_SAT }, { buyerSats: 546 });
    expect(textsOf('cat21-cat-unit-stays-line')).toEqual([
      keepNumbersOnOneLine('The uncommon sat from block 9 is not lost: it stays yours.'),
    ]);
    expect(document.body.textContent).not.toContain('Moving it');
    expect(textsOf('cat21-cat-unit-item')).toEqual(['Cat #9']);
    expect(screen.queryByTestId(BOX)).toBeNull();
    fireEvent.click(screen.getByTestId('cat21-confirmation-approve'));
    expect(onApprove).toHaveBeenCalledWith([]);
  });

  it('more than the scan lists, on a coin that goes along in part: held, never told as staying', async () => {
    const [common, ...rest] = firstSatsOf(1_100);
    const satRanges: [number, number][] = [[common[0], common[1] + 100], ...rest];
    await openDialog({ satRanges }, { buyerSats: 546 });
    expect(textsOf('cat21-cat-unit-stays-line')).toEqual([]);
    expect(isApproveHeld()).toBe(true);
  });

  it('one of two leaves: the box names that one, the line the other', async () => {
    const satRanges: [number, number][] = [
      [9 * BLOCK_SATS - 300, 9 * BLOCK_SATS + 300],
      [12 * BLOCK_SATS - 300, 12 * BLOCK_SATS + 1_100],
    ];
    await openDialog({ satRanges }, { buyerSats: 546 });
    expect(textsOf('cat21-asset-consent-statement')).toEqual([
      goesToBuyer('the uncommon sat from block 9 goes to the buyer'),
    ]);
    expect(textsOf('cat21-cat-unit-stays-line')).toEqual([
      keepNumbersOnOneLine('The uncommon sat from block 12 is not lost: it stays yours.'),
    ]);
    expect(isApproveHeld()).toBe(true);
  });

  it('is not shown as leaving while it is not known yet where it goes', async () => {
    await openDialog({ satRanges: ONE_RARE_SAT }, { buyerSats: 546, isUnknown: true });
    expect(textsOf('cat21-cat-unit-checking')).toEqual(['Checking what sits on the cat’s coin…']);
    expect(document.body.textContent).not.toContain('Moving it');
    expect(isApproveHeld()).toBe(true);
  });
});
