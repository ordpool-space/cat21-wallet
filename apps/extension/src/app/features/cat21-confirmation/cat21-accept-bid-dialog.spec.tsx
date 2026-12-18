// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import {
  type CatUtxoContent,
  defaultCoinLink,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it } from 'vitest';

import { Cat21CatUnitNotice } from './cat21-cat-unit-notice';
import {
  type CatUnitState,
  catUnitHoldsApprove,
  describeCatUnit,
  readCatUnit,
} from './cat21-cat-unit.model';
import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';

/**
 * The accept-bid confirm dialog as the confirm route composes it: what sits on
 * the seller's cat coin (`Cat21CatUnitNotice`) in the notice slot, Approve held
 * by `catUnitHoldsApprove`. The coin is read through the SDK's real accept
 * rule (`readCatUnit` with the bid's names); only the content port, the IO
 * boundary, is stubbed with `CatUtxoContent` as `inspectCatUtxoViaOrd` returns
 * it.
 */

const TXID = 'ab'.repeat(32);
const OUTPOINT = `${TXID}:0`;
const CAT_ID = parseCatId('c1'.repeat(32));
const INSCRIPTION_ID = normalizeInscriptionId(`${'d3'.repeat(32)}i0`);

const plainCat: CatUtxoContent = {
  indexed: true,
  assets: [{ kind: 'cat', catId: CAT_ID, number: 12, satpoint: `${OUTPOINT}:0`, sat: 1_000 }],
  runeNames: [],
  runeBalances: null,
};
const catAndInscriptionOnAnotherSat: CatUtxoContent = {
  ...plainCat,
  assets: [
    ...plainCat.assets,
    {
      kind: 'inscription',
      inscriptionId: INSCRIPTION_ID,
      number: 7,
      satpoint: `${OUTPOINT}:330`,
      sat: 1_330,
    },
  ],
};
const catAndRune: CatUtxoContent = {
  ...plainCat,
  runeNames: ['UNCOMMON•GOODS'],
  runeBalances: { 'UNCOMMON•GOODS': { amount: '1', divisibility: 0, symbol: null } },
};

// The bid's names as an agent's request carries them: the cat only.
const names = { source: 'request' as const, names: { catIds: [CAT_ID], inscriptionIds: [] } };

const acceptCopy = makeCat21ConfirmationCopy(
  {
    bidPsbt: 'aabbcc',
    expectedCatId: CAT_ID,
    expectedCatIds: [CAT_ID],
    expectedInscriptionIds: [],
    expectedPriceSats: 21_000,
    expectedSellerUtxo: { txid: TXID, vout: 0 },
    mode: 'manual',
  },
  12
);

function renderDialog(state: CatUnitState) {
  const view = describeCatUnit(state, (kind, ref) => defaultCoinLink(kind, ref));
  render(
    <Cat21ConfirmationDialog
      copy={acceptCopy}
      fundingNotice={view ? <Cat21CatUnitNotice view={view} /> : null}
      approveDisabled={catUnitHoldsApprove(state)}
      onApprove={() => undefined}
      onReject={() => undefined}
    />
  );
}

function readWith(content: CatUtxoContent | null) {
  const port = {
    inspectCatUtxo: () =>
      content ? Promise.resolve(content) : Promise.reject(new Error('ord answered HTTP 503')),
  };
  return readCatUnit(port, OUTPOINT, names);
}

function approve() {
  return screen.getByTestId('cat21-confirmation-approve');
}

afterEach(cleanup);

describe('the accept-bid confirm dialog', () => {
  it('(a) a plain cat coin: names the cat, Approve is live', async () => {
    renderDialog(await readWith(plainCat));
    expect(screen.getByTestId('cat21-cat-unit-moves').textContent).toContain('Cat #12');
    expect(screen.queryByTestId('cat21-cat-unit-refused')).toBeNull();
    expect(approve().hasAttribute('disabled')).toBe(false);
  });

  it.each([
    ['an inscription on another sat', catAndInscriptionOnAnotherSat],
    ['a rune', catAndRune],
  ])(
    '(b) a cat coin that also carries %s: refused before Approve, Approve held',
    async (_label, content) => {
      renderDialog(await readWith(content));
      const refused = screen.getByTestId('cat21-cat-unit-refused');
      expect(refused.textContent).toContain('This coin can’t be traded');
      expect(approve().hasAttribute('disabled')).toBe(true);
      // The refusal is read before the button: it precedes it in the document.
      expect(
        refused.compareDocumentPosition(approve()) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
  );

  it('(c) unknown content (the read failed): refused before Approve, Approve held', async () => {
    const state = await readWith(null);
    expect(state).toMatchObject({ status: 'refused', reason: 'content-unknown' });
    renderDialog(state);
    const refused = screen.getByTestId('cat21-cat-unit-refused');
    expect(refused.textContent).toContain('This coin can’t be traded');
    expect(approve().hasAttribute('disabled')).toBe(true);
    expect(
      refused.compareDocumentPosition(approve()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
