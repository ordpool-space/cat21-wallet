// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConsentDialog } from '@tests/unit/cat21-consent-dialog';
import {
  Network,
  cat21OrdKeyOfCat,
  inspectCatUtxoViaOrd,
  keepNumbersOnOneLine,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { builtCoinAnswers, routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  Cat21AcceptBidIntent,
  Cat21Intent,
  Cat21TransferIntent,
} from '@background/cat21/types';

import { cantAcceptLabel, readConfirmableCatUnit } from './cat21-cat-unit.model';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * The asset-safety matrix, row 4, the hard cases of accepting a bid that no
 * confirmation lifts, as the seller's manual confirm dialog shows them: the
 * SDK's sentence, no box, Approve held under "Can't accept this coin", and
 * nothing signed.
 *
 * The seller's coin is read through the SDK's own reader
 * (`inspectCatUtxoViaOrd`) over answers the SDK builds from its captured ones
 * (`builtCoinAnswers`: the captured `/output` and `/inscription` answers of
 * stock ord and cat21-ord, regtest, 2026-12-18, with the outpoint, value and
 * each asset's place set). The dialog is composed as the confirm route
 * composes it (`ConsentDialog`).
 *
 * A name given twice (4a) is refused by the SDK's accept rule before the coin
 * is read, so its sentence names the cat by its mint txid; a cat away from
 * the coin's first sat (4b) is refused by the same rule.
 */

const ORD_BASE = 'https://ord.example';
const CAT21_ORD_BASE = 'https://cat21-ord.example';
const ESPLORA_BASE = 'https://electrs.example';
const OUTPOINT = `${'5a'.repeat(32)}:0`;
const CAT_ID = parseCatId('c1'.repeat(32));
const CAT_NUMBER = 9;

/** The SDK's reader over the built answers for a 2000-sat coin with the cat at `catOffset`. */
function coinWithCatAt(catOffset: number) {
  const routes = routesForCoinAnswers(
    builtCoinAnswers({
      outpoint: OUTPOINT,
      value: 2_000,
      cats: [{ key: cat21OrdKeyOfCat(CAT_ID), number: CAT_NUMBER, offset: catOffset }],
    }),
    { ordApiUrl: ORD_BASE, cat21OrdApiUrl: CAT21_ORD_BASE, esploraApiUrl: ESPLORA_BASE }
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const body = routes[String(url)];
      return Promise.resolve(
        body === undefined
          ? new Response('not found', { status: 404 })
          : new Response(JSON.stringify(body), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
      );
    })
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

function acceptIntent(expectedCatIds: string[]): Cat21AcceptBidIntent {
  return {
    bidPsbt: 'aabbcc',
    expectedCatId: CAT_ID,
    expectedCatIds,
    expectedInscriptionIds: [],
    expectedPriceSats: 21_000,
    expectedSellerUtxo: { txid: OUTPOINT.split(':')[0], vout: 0 },
    mode: 'manual',
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('matrix row 4: an accept no confirmation lifts', () => {
  it.each([
    [
      '4a, the cat named twice',
      0,
      [CAT_ID, CAT_ID],
      `The cat minted in ${CAT_ID} is named twice. Name each cat and inscription once.`,
    ],
    [
      '4b, the cat away from the coin’s first sat',
      600,
      [CAT_ID],
      `Cat #${CAT_NUMBER} does not sit on the first sat of this coin. A coin like this cannot be traded for now.`,
    ],
  ])(
    '%s: the SDK’s sentence, no box, Approve held, nothing signed',
    async (_label, catOffset, catIds, sentence) => {
      const state = await readConfirmableCatUnit(coinWithCatAt(catOffset), OUTPOINT, {
        names: { catIds, inscriptionIds: [] },
      });
      expect(state).toMatchObject({ status: 'refused', rule: 'bid' });
      const onApprove = vi.fn();
      render(
        <ConsentDialog
          intent={acceptIntent(catIds)}
          state={state}
          outlook={{ status: 'unknown' }}
          onApprove={onApprove}
        />
      );
      // The text: the SDK's sentence, word for word.
      expect(screen.getByTestId('cat21-cat-unit-refused').textContent).toContain(
        keepNumbersOnOneLine(sentence)
      );
      // No box to tick.
      expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
      // Nothing is signed: a click on Approve reaches nothing.
      const approve = screen.getByTestId('cat21-confirmation-approve');
      fireEvent.click(approve);
      expect(onApprove).not.toHaveBeenCalled();
      // The gate behind it: Approve held under its refused label.
      expect(approve.textContent).toBe(cantAcceptLabel);
      expect(approve.hasAttribute('disabled')).toBe(true);
    }
  );
});

describe('a cat’s coin with an asset whose place the index does not name', () => {
  const UNPLACED_ID = normalizeInscriptionId(`${'aa'.repeat(32)}i0`);
  const port = {
    inspectCatUtxo: (outpoint: string) =>
      Promise.resolve({
        indexed: true,
        spent: false,
        assets: [
          {
            kind: 'cat' as const,
            catId: CAT_ID,
            number: CAT_NUMBER,
            satpoint: `${outpoint}:0`,
            sat: null,
          },
          {
            kind: 'inscription' as const,
            inscriptionId: UNPLACED_ID,
            number: 7,
            satpoint: null,
            sat: null,
          },
        ],
        runeNames: [],
        runeBalances: null,
        rareSats: [],
        moreRareSats: false,
      }),
  };
  const transfer: Cat21TransferIntent = {
    catId: CAT_ID,
    recipient: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    feeRate: 5,
  };

  it.each<[string, Cat21Intent, Parameters<typeof readConfirmableCatUnit>[2]]>([
    ['a transfer', transfer, { transferOf: CAT_ID }],
    [
      'an accept',
      { ...acceptIntent([CAT_ID]), expectedInscriptionIds: [UNPLACED_ID] },
      { names: { catIds: [CAT_ID], inscriptionIds: [UNPLACED_ID] } },
    ],
  ])('%s: the reason, no box, Approve held, nothing signed', async (_label, intent, action) => {
    const state = await readConfirmableCatUnit(port, OUTPOINT, action);
    expect(state).toMatchObject({ status: 'refused', reason: 'content-unknown' });
    const onApprove = vi.fn();
    render(
      <ConsentDialog
        intent={intent}
        state={state}
        outlook={{ status: 'unknown' }}
        onApprove={onApprove}
      />
    );
    expect(screen.getByTestId('cat21-cat-unit-refused').textContent).toContain(
      keepNumbersOnOneLine(
        'This coin carries Inscription aaaaaaaa…aaaaaai0, and the index does not say where on the coin it sits, so it cannot be moved safely.'
      )
    );
    expect(screen.queryByTestId('cat21-asset-consent-checkbox')).toBeNull();
    const approve = screen.getByTestId('cat21-confirmation-approve');
    expect(approve.hasAttribute('disabled')).toBe(true);
    fireEvent.click(approve);
    expect(onApprove).not.toHaveBeenCalled();
  });
});
