// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { renderFundingDialog } from '@tests/unit/cat21-funding-dialog';
import { type UtxoAssetDetail, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it } from 'vitest';

import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';
import { Cat21FundingNotice } from './cat21-funding-notice';
import {
  type FundingCandidate,
  type FundingPreviewState,
  type FundingViewContext,
  describeFundingPicker,
} from './cat21-funding-notice.model';
import { Cat21FundingPicker } from './cat21-funding-picker';

/**
 * The SDK's statements name a full 64-character id and a full address, and
 * its sentences hold numbers to their neighbours by non-breaking spaces
 * (kept as the SDK sends them). Every element of the cat21
 * confirm dialog that renders such a sentence lets a long word break, so the
 * dialog never grows wider than the popup. The real popup's width is pinned by
 * the mainnet lane's `cat21-mint-landing-overflow.spec.ts`; this spec pins the
 * style on each element, the ones that lane's state does not render included.
 */

/** The class `overflowWrap="anywhere"` renders with. */
const WRAP_CLASS = 'ov-wrap_anywhere';

function wraps(node: Element): boolean {
  return node.className.includes(WRAP_CLASS);
}

const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;
const RECIPIENT = 'bc1pmk2sacpfyy4v5phl8tq6eggu4e8laztep7fsgkkx0nc6m9vydjesaw0g2r';
/** A statement as the SDK words one: the full id, and the destination's full address. */
const LONG = `I know that Inscription ${INSCRIPTION_ID} goes to the recipient (${RECIPIENT}).`;

const ASSETS: UtxoAssetDetail = {
  inscriptionIds: [INSCRIPTION_ID],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  runeBalances: null,
  rareSats: [],
  incomplete: false,
  moreRareSats: false,
};
const ASSET_COIN: FundingCandidate = {
  txid: '3'.repeat(64),
  vout: 2,
  value: 70_000,
  bucket: 'assets',
  assets: ASSETS,
};
const ONE_ADDRESS: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'one-address-for-everything',
  fiat: null,
};
const costs = {
  vsize: null,
  feeSats: null,
  changeSats: null,
  absorbedSubDustSats: null,
  catSats: null,
};
/** A one-address account stopped on a named asset: the held notice with its layout line, the list open. */
const expertRequired: FundingPreviewState = {
  status: 'expert-required',
  assets: ASSETS,
  fundingUtxo: null,
  cause: 'named-assets',
  picker: {
    candidates: [ASSET_COIN],
    recommended: ASSET_COIN,
    recommendationStatus: 'expert-required',
    candidateFees: [],
    droppedSelection: null,
    recommendedUsable: true,
  },
  costs,
};

const mintCopy = makeCat21ConfirmationCopy(
  { recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', feeRate: 5, mode: 'manual' },
  null
);

afterEach(cleanup);

describe('a long id in the SDK’s sentences wraps', () => {
  it('the "Can’t fund this action" box’s sentence', () => {
    render(
      <Cat21FundingNotice
        model={{ kind: 'unavailable', reason: LONG }}
        limitReason={null}
        limitTitle={null}
        onTryAgain={null}
        context={ONE_ADDRESS}
        onChooseCoin={() => undefined}
      />
    );
    const reason = screen.getByTestId('cat21-funding-notice-reason');
    expect(reason.textContent).toBe(LONG);
    expect(wraps(reason)).toBe(true);
  });

  it('the asset notice’s sentence and its layout line', () => {
    renderFundingDialog(expertRequired, ONE_ADDRESS);
    expect(wraps(screen.getByTestId('cat21-funding-notice-sentence'))).toBe(true);
    expect(wraps(screen.getByTestId('cat21-funding-notice-layout'))).toBe(true);
  });

  it('the coin list’s lines: dropped, list line, status notes, the reason a coin is not pickable', () => {
    const picker = describeFundingPicker(expertRequired, ONE_ADDRESS);
    if (!picker) throw new Error('expected a coin list');
    const [row] = picker.rows;
    render(
      <Cat21FundingPicker
        model={{
          ...picker,
          dropped: LONG,
          listLine: LONG,
          rows: [
            {
              ...row,
              pickable: false,
              card: { ...row.card, statusNotes: [LONG], disabledReason: LONG },
            },
          ],
        }}
        open
        onPick={() => undefined}
        onScan={() => undefined}
      />
    );
    for (const testId of [
      'cat21-funding-picker-dropped',
      'cat21-funding-picker-list-line',
      'cat21-funding-picker-status',
      'cat21-funding-picker-unpickable',
    ]) {
      const node = screen.getByTestId(testId);
      expect(node.textContent).toBe(LONG);
      expect(wraps(node)).toBe(true);
    }
  });

  it('the dialog’s submit error', () => {
    render(
      <Cat21ConfirmationDialog
        shown=""
        onOpenLimits={null}
        copy={mintCopy}
        fundingNotice={null}
        approveDisabled={false}
        submitError={LONG}
        onApprove={() => undefined}
        onReject={() => undefined}
      />
    );
    const error = screen.getByTestId('cat21-confirmation-error');
    expect(error.textContent).toContain(INSCRIPTION_ID);
    expect(wraps(error)).toBe(true);
  });
});
