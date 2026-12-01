// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { type UtxoAssetDetail, coinAssetParts, defaultCoinLink } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it } from 'vitest';

import { Cat21CoinContentLine } from './cat21-coin-content-line';
import {
  type FundingCandidate,
  type FundingPreviewState,
  type FundingViewContext,
  describeFundingPicker,
} from './cat21-funding-notice.model';
import { Cat21FundingPicker } from './cat21-funding-picker';

/**
 * The coin content lines as rendered (FORM-CONCEPT "Identifiers"): a line
 * that carries an inscription id ("Inscription <short id>", "Cat <short id>")
 * sets the shortened id apart in its own span, which the line's style puts in
 * Fira Code; a line without one (a numbered cat, a rune) has no such span.
 * The text of every line stays exactly the SDK's.
 */

const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;
const UNNUMBERED_CAT_ID = `${'cd'.repeat(32)}i0`;
const NUMBERED_CAT_ID = `${'ef'.repeat(32)}i0`;

const empty: UtxoAssetDetail = {
  inscriptionIds: [],
  runeNames: [],
  catIds: [],
  cats: [],
  catSat: null,
  rareSat: null,
  runeBalances: null,
};

const ASSETS: UtxoAssetDetail = {
  ...empty,
  inscriptionIds: [INSCRIPTION_ID],
  runeNames: ['UNCOMMON•GOODS'],
  cats: [
    { id: UNNUMBERED_CAT_ID, number: null },
    { id: NUMBERED_CAT_ID, number: 7 },
  ],
};

const MAINNET: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
};

const CLEAN: FundingCandidate = { txid: '1'.repeat(64), vout: 0, value: 40_000, bucket: 'clean' };
const ASSET_COIN: FundingCandidate = {
  txid: '3'.repeat(64),
  vout: 2,
  value: 70_000,
  bucket: 'assets',
  assets: ASSETS,
};

function ready(): FundingPreviewState {
  return {
    status: 'ready',
    assets: null,
    fundingUtxo: CLEAN,
    cause: null,
    picker: {
      candidates: [CLEAN, ASSET_COIN],
      recommended: CLEAN,
      recommendationStatus: 'auto',
      candidateFees: [],
      droppedSelection: null,
    },
    costs: {
      vsize: null,
      feeSats: null,
      changeSats: null,
      absorbedSubDustSats: null,
      catSats: null,
    },
  };
}

function short(id: string): string {
  return `${id.slice(0, 8)}…${id.slice(-8)}`;
}

afterEach(cleanup);

describe('coin content lines on a picker card', () => {
  it('sets the inscription and the unnumbered cat id apart, nothing else, and keeps every text', () => {
    const model = describeFundingPicker(ready(), MAINNET);
    if (model == null) throw new Error('two coins make a picker');
    render(
      <Cat21FundingPicker model={model} open onPick={() => undefined} onScan={() => undefined} />
    );
    const lines = screen.getAllByTestId('cat21-funding-picker-asset');
    expect(lines.map(line => line.textContent)).toEqual([
      `Inscription ${short(INSCRIPTION_ID)}`,
      'Rune UNCOMMON•GOODS, amount unknown',
      `Cat ${short(UNNUMBERED_CAT_ID)}`,
      'Cat #7',
    ]);
    expect(
      lines.map(
        line => within(line).queryByTestId('cat21-funding-picker-asset-id')?.textContent ?? null
      )
    ).toEqual([short(INSCRIPTION_ID), null, short(UNNUMBERED_CAT_ID), null]);
  });
});

describe('Cat21CoinContentLine', () => {
  const [inscriptionPart] = coinAssetParts({ ...empty, inscriptionIds: [INSCRIPTION_ID] });
  const line = {
    text: `Inscription ${short(INSCRIPTION_ID)}`,
    title: INSCRIPTION_ID,
    href: null,
  };

  it('keeps the plain text when the part does not spell the line', () => {
    render(
      <Cat21CoinContentLine
        line={{ ...line, text: 'Something else' }}
        asset
        part={inscriptionPart}
        testId="probe"
      />
    );
    expect(screen.getByTestId('probe').textContent).toBe('Something else');
    expect(screen.queryByTestId('probe-id')).toBeNull();
  });

  it('keeps the plain text without a part', () => {
    render(<Cat21CoinContentLine line={line} asset testId="probe" />);
    expect(screen.getByTestId('probe').textContent).toBe(line.text);
    expect(screen.queryByTestId('probe-id')).toBeNull();
  });
});
