// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { type UtxoAssetDetail, defaultCoinLink, parseCatId } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it } from 'vitest';

import { makeCat21ConfirmationCopy } from './cat21-confirmation-copy';
import { Cat21ConfirmationDialog } from './cat21-confirmation-dialog';
import { Cat21FundingNotice } from './cat21-funding-notice';
import {
  type FundingCandidate,
  type FundingPreviewState,
  type FundingViewContext,
  describeFundingNotice,
  describeFundingPicker,
  isApproveBlocked,
} from './cat21-funding-notice.model';
import { Cat21FundingPicker } from './cat21-funding-picker';

/**
 * The funding warnings of a cat21 confirm dialog are read before Approve: the
 * asset notice, the blocked (expert-required) notice and the coin list it
 * opens sit before the button in the document, as the confirm route composes
 * them into the dialog's notice slot.
 */

const CAT_ID = parseCatId('c1'.repeat(32));
const ASSETS: UtxoAssetDetail = {
  inscriptionIds: [`${'ab'.repeat(32)}i0`],
  runeNames: [],
  catIds: [CAT_ID],
  cats: [{ catId: CAT_ID, number: 7 }],
  catSat: null,
  rareSat: null,
  runeBalances: null,
};
const ASSET_COIN: FundingCandidate = {
  txid: '3'.repeat(64),
  vout: 2,
  value: 70_000,
  bucket: 'assets',
  assets: ASSETS,
};
const MAINNET: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
};
const costs = {
  vsize: null,
  feeSats: null,
  changeSats: null,
  absorbedSubDustSats: null,
  catSats: null,
};

const assetNotice: FundingPreviewState = {
  status: 'asset-notice',
  assets: ASSETS,
  fundingUtxo: ASSET_COIN,
  cause: null,
  picker: {
    candidates: [ASSET_COIN],
    recommended: ASSET_COIN,
    recommendationStatus: 'asset-notice',
    candidateFees: [],
    droppedSelection: null,
  },
  costs,
};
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
  },
  costs,
};

const mintCopy = makeCat21ConfirmationCopy(
  { recipient: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', feeRate: 5, mode: 'manual' },
  null
);

function renderDialog(state: FundingPreviewState) {
  const model = describeFundingNotice(state);
  const picker = describeFundingPicker(state, MAINNET);
  render(
    <Cat21ConfirmationDialog
      copy={mintCopy}
      fundingNotice={
        <>
          <Cat21FundingNotice model={model} context={MAINNET} onChooseCoin={() => undefined} />
          {picker ? (
            <Cat21FundingPicker
              model={picker}
              open={picker.mustChoose}
              onPick={() => undefined}
              onScan={() => undefined}
            />
          ) : null}
        </>
      }
      approveDisabled={isApproveBlocked(model)}
      onApprove={() => undefined}
      onReject={() => undefined}
    />
  );
}

function before(warning: HTMLElement, cta: HTMLElement) {
  return Boolean(warning.compareDocumentPosition(cta) & Node.DOCUMENT_POSITION_FOLLOWING);
}

afterEach(cleanup);

describe('cat21 funding warnings come before Approve', () => {
  it('the asset notice naming the coin', () => {
    renderDialog(assetNotice);
    const notice = screen.getByTestId('cat21-funding-notice');
    expect(before(notice, screen.getByTestId('cat21-confirmation-approve'))).toBe(true);
  });

  it('the blocked notice and the coin list it opens (expert-required), Approve held', () => {
    renderDialog(expertRequired);
    const approve = screen.getByTestId('cat21-confirmation-approve');
    expect(before(screen.getByTestId('cat21-funding-notice-blocked'), approve)).toBe(true);
    expect(before(screen.getByTestId('cat21-funding-picker'), approve)).toBe(true);
    expect(approve.hasAttribute('disabled')).toBe(true);
  });
});
