// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { renderFundingDialog } from '@tests/unit/cat21-funding-dialog';
import { isBefore } from '@tests/unit/document-order';
import { type UtxoAssetDetail, defaultCoinLink, parseCatId } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  FundingCandidate,
  FundingPreviewState,
  FundingViewContext,
} from './cat21-funding-notice.model';

// The second a button waits is of no matter here.
vi.mock(
  '@app/features/shown-fee/use-deliberate-press',
  () => import('@tests/unit/approve-without-hold')
);

/**
 * The funding warnings of a cat21 confirm dialog are read before Approve: the
 * asset notice, the blocked (expert-required) notice and the coin list it
 * opens sit before the button in the document. The dialog's notice slot is
 * what these pin; the route's composition of that slot and of the Approve gate
 * is pinned by the architecture spec ("the confirm route derives the notice AND
 * the CTA gate from ONE preview model").
 */

const CAT_ID = parseCatId('c1'.repeat(32));
const ASSETS: UtxoAssetDetail = {
  inscriptionIds: [`${'ab'.repeat(32)}i0`],
  runeNames: [],
  catIds: [CAT_ID],
  cats: [{ catId: CAT_ID, number: 7, sat: null }],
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
const MAINNET: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
  fiat: null,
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
    recommendedUsable: true,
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
    recommendedUsable: true,
  },
  costs,
};

function renderDialog(state: FundingPreviewState) {
  renderFundingDialog(state, MAINNET);
}

afterEach(cleanup);

describe('cat21 funding warnings come before Approve', () => {
  it('the asset notice naming the coin', () => {
    renderDialog(assetNotice);
    const notice = screen.getByTestId('cat21-funding-notice');
    const approve = screen.getByTestId('cat21-confirmation-approve');
    expect(isBefore(notice, approve)).toBe(true);
    // A separate payment address: the notice informs, Approve stays live.
    expect(approve.hasAttribute('disabled')).toBe(false);
  });

  it('the blocked notice and the coin list it opens (expert-required), Approve held', () => {
    renderDialog(expertRequired);
    const approve = screen.getByTestId('cat21-confirmation-approve');
    expect(isBefore(screen.getByTestId('cat21-funding-notice-blocked'), approve)).toBe(true);
    expect(isBefore(screen.getByTestId('cat21-funding-picker'), approve)).toBe(true);
    expect(approve.hasAttribute('disabled')).toBe(true);
  });
});
