// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { isBefore } from '@tests/unit/document-order';
import {
  type CatUtxoContent,
  defaultCoinLink,
  normalizeInscriptionId,
  parseCatId,
} from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Cat21CatUnitNotice } from './cat21-cat-unit-notice';
import {
  type CatUnitState,
  cantAcceptLabel,
  catUnitHoldsApprove,
  consentHoldsApprove,
  describeCatUnit,
  readCatUnit,
  readConfirmableCatUnit,
  refusedAcceptLabel,
} from './cat21-cat-unit.model';
import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * The accept-bid confirm dialog: what sits on the seller's cat coin
 * (`Cat21CatUnitNotice`) in the notice slot, Approve held by
 * `catUnitHoldsApprove`. The route's composition of exactly these two is
 * pinned by the architecture spec (the cat unit notice and the Approve gate of
 * `cat21-confirm-route.tsx`). The coin is read through the SDK's real accept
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
  spent: false,
  assets: [{ kind: 'cat', catId: CAT_ID, number: 12, satpoint: `${OUTPOINT}:0`, sat: 1_000 }],
  runeNames: [],
  runeBalances: null,
  rareSats: [],
  moreRareSats: false,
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

const acceptIntent = {
  bidPsbt: 'aabbcc',
  expectedCatId: CAT_ID,
  expectedCatIds: [CAT_ID],
  expectedInscriptionIds: [],
  expectedPriceSats: 21_000,
  expectedSellerUtxo: { txid: TXID, vout: 0 },
  mode: 'manual' as const,
};
const acceptCopy = makeCat21ConfirmationCopy(acceptIntent, 12);

function renderDialog(state: CatUnitState) {
  const view = describeCatUnit(state, (kind, ref) => defaultCoinLink(kind, ref), null);
  render(
    <Cat21ConfirmationDialog
      shown=""
      onOpenLimits={null}
      copy={{
        ...acceptCopy,
        approveButtonLabel:
          refusedAcceptLabel(acceptIntent, state) ?? acceptCopy.approveButtonLabel,
      }}
      fundingNotice={view ? <Cat21CatUnitNotice view={view} onTryAgain={null} /> : null}
      approveDisabled={
        catUnitHoldsApprove(state) || consentHoldsApprove(state, { status: 'unknown' }, [])
      }
      onApprove={() => undefined}
      onReject={() => undefined}
    />
  );
}

function portOf(content: CatUtxoContent | null) {
  return {
    inspectCatUtxo: () =>
      content ? Promise.resolve(content) : Promise.reject(new Error('ord answered HTTP 503')),
  };
}

function readWith(content: CatUtxoContent | null) {
  return readCatUnit(portOf(content), OUTPOINT, 'accept', names);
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
    // An acceptable coin keeps the accept label.
    expect(approve().textContent).toBe('Accept bid');
  });

  it.each([
    ['an inscription the bid does not name', catAndInscriptionOnAnotherSat, names, 'not-named'],
    [
      'a named inscription away from the coin\u2019s first sat',
      catAndInscriptionOnAnotherSat,
      {
        source: 'request' as const,
        names: { catIds: [CAT_ID], inscriptionIds: [INSCRIPTION_ID] },
      },
      'offset-not-zero',
    ],
  ])(
    '(b) a cat coin that also carries %s: refused before Approve, Approve held',
    async (_label, content, bidNames, reason) => {
      const state = await readCatUnit(portOf(content), OUTPOINT, 'accept', bidNames);
      expect(state).toMatchObject({ status: 'refused', reason });
      renderDialog(state);
      const refused = screen.getByTestId('cat21-cat-unit-refused');
      expect(refused.textContent).toContain('This coin can\u2019t be traded');
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(approve().textContent).toBe(cantAcceptLabel);
      // The refusal is read before the button.
      expect(isBefore(refused, approve())).toBe(true);
    }
  );

  it.each([
    ['a rune', catAndRune, 'runes'],
    ['unknown content (the read failed)', null, 'content-unknown'],
  ])(
    '(c) a cat coin with %s: the seller confirms it instead of a refusal, Approve held until then',
    async (_label, content, reason) => {
      // The person's dialog reads the coin under the SDK's confirmable rule:
      // runes and content that could not be checked leave only with the
      // seller's confirmation (cat21-asset-consent.spec.tsx pins the box).
      const state = await readConfirmableCatUnit(portOf(content), OUTPOINT, { names: names.names });
      expect(state).toMatchObject({ status: 'needs-consent', reason });
      renderDialog(state);
      const notice = screen.getByTestId('cat21-cat-unit-confirm');
      expect(screen.queryByTestId('cat21-cat-unit-refused')).toBeNull();
      expect(approve().hasAttribute('disabled')).toBe(true);
      expect(approve().textContent).not.toBe(cantAcceptLabel);
      expect(isBefore(notice, approve())).toBe(true);
    }
  );
});

describe('refusedAcceptLabel', () => {
  it('words the held accept button as agreed', () => {
    expect(cantAcceptLabel).toBe('Can’t accept this coin');
  });

  it('leaves every other action its own label, a refused coin included', async () => {
    const refused = await readWith(catAndRune);
    expect(refused).toMatchObject({ status: 'refused' });
    const transfer = {
      catId: CAT_ID,
      recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
      feeRate: 5,
    };
    expect(refusedAcceptLabel(transfer, refused)).toBeNull();
    expect(refusedAcceptLabel(acceptIntent, refused)).toBe(cantAcceptLabel);
  });
});
