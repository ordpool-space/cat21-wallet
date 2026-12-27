// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import {
  type UtxoAssetDetail,
  coinAssetLines,
  defaultCoinLink,
  parseCatId,
} from 'ordpool-sdk/core';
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
 * that carries an inscription id ("Inscription <short id>")
 * sets the shortened id apart in its own span, which the line's style puts in
 * Fira Code; a line without one (a cat, a rune) has no such span.
 * The text of every line stays exactly the SDK's.
 */

const INSCRIPTION_ID = `${'ab'.repeat(32)}i0`;
const UNNUMBERED_CAT_ID = parseCatId('cd'.repeat(32));
const NUMBERED_CAT_ID = parseCatId('ef'.repeat(32));

const empty: UtxoAssetDetail = {
  inscriptionIds: [],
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

const ASSETS: UtxoAssetDetail = {
  ...empty,
  inscriptionIds: [INSCRIPTION_ID],
  runeNames: ['UNCOMMON•GOODS'],
  cats: [
    { catId: UNNUMBERED_CAT_ID, number: null, sat: null },
    { catId: NUMBERED_CAT_ID, number: 7, sat: null },
  ],
};

const MAINNET: FundingViewContext = {
  feeRate: 5,
  linkFor: (kind, ref) => defaultCoinLink(kind, ref),
  topology: 'separate-payment-address',
  fiat: null,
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
      recommendedUsable: true,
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
  it('sets only the inscription id apart, never a cat id, and keeps every text', () => {
    const model = describeFundingPicker(ready(), MAINNET);
    if (model == null) throw new Error('two coins make a picker');
    render(
      <Cat21FundingPicker model={model} open onPick={() => undefined} onScan={() => undefined} />
    );
    const lines = screen.getAllByTestId('cat21-funding-picker-asset');
    expect(lines.map(line => line.textContent)).toEqual([
      `Inscription ${short(INSCRIPTION_ID)}`,
      'Rune UNCOMMON•GOODS (amount unknown)',
      'Cat #7',
      // A cat without a number is never named by an id.
      'A cat, number unknown',
    ]);
    expect(
      lines.map(
        line => within(line).queryByTestId('cat21-funding-picker-asset-id')?.textContent ?? null
      )
    ).toEqual([short(INSCRIPTION_ID), null, null, null]);
  });
});

describe('Cat21CoinContentLine', () => {
  const [inscriptionLine] = coinAssetLines({ ...empty, inscriptionIds: [INSCRIPTION_ID] });

  it('sets the id of a line that carries one apart, from the line’s own parts', () => {
    if (inscriptionLine == null) throw new Error('an inscription gives a line');
    render(<Cat21CoinContentLine line={inscriptionLine} asset testId="probe" />);
    expect(screen.getByTestId('probe').tagName).toBe('BUTTON');
    expect(screen.getByTestId('probe').textContent).toBe(inscriptionLine.text);
    expect(screen.getByTestId('probe-id').textContent).toBe(short(INSCRIPTION_ID));
  });

  it('sets the id apart on a line without a link too (rendered as text, as on regtest)', () => {
    if (inscriptionLine == null) throw new Error('an inscription gives a line');
    render(<Cat21CoinContentLine line={{ ...inscriptionLine, href: null }} asset testId="probe" />);
    expect(screen.getByTestId('probe').tagName).toBe('SPAN');
    expect(screen.getByTestId('probe').textContent).toBe(inscriptionLine.text);
    expect(screen.getByTestId('probe-id').textContent).toBe(short(INSCRIPTION_ID));
  });

  it('keeps the plain text for parts without an id (a numbered cat)', () => {
    render(
      <Cat21CoinContentLine
        line={{
          text: 'Cat\u00A0#7',
          title: NUMBERED_CAT_ID,
          href: null,
          parts: { kind: 'cat', label: 'Cat\u00A0#7', id: null, short: null },
        }}
        asset
        testId="probe"
      />
    );
    expect(screen.getByTestId('probe').textContent).toBe('Cat\u00A0#7');
    expect(screen.queryByTestId('probe-id')).toBeNull();
  });

  it('keeps the plain text for a line without parts ("Plain bitcoin")', () => {
    render(
      <Cat21CoinContentLine
        line={{ text: 'Plain bitcoin', title: null, href: null }}
        asset={false}
        testId="probe"
      />
    );
    expect(screen.getByTestId('probe').textContent).toBe('Plain bitcoin');
    expect(screen.queryByTestId('probe-id')).toBeNull();
  });
});
