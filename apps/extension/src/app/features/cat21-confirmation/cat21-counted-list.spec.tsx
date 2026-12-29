// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { countedCoin } from '@tests/unit/counted-coin';
import { isBefore } from '@tests/unit/document-order';
import {
  NBSP,
  type NamedAsset,
  Network,
  type SentenceCount,
  type UtxoAssetDetail,
  assetConsentRequest,
  assetDetailOfClassification,
  classifyOutpoint,
  coinAssetLines,
  defaultCoinLink,
} from 'ordpool-sdk/core';
import { routesForCoinAnswers } from 'ordpool-sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Cat21CoinContentLine } from './cat21-coin-content-line';
import { Cat21SentenceCounts } from './cat21-counted-list';

const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));

const HUNDREDS = 300;

function inscriptionId(position: number): string {
  return `${position.toString(16).padStart(64, '0')}i0`;
}
function inscription(position: number): NamedAsset {
  const id = inscriptionId(position);
  return {
    kind: 'inscription',
    id,
    name: `Inscription ${id}`,
    link: { kind: 'inscription', ref: id },
  };
}

const COUNT: SentenceCount = {
  label: `${HUNDREDS} inscriptions`,
  kind: 'inscription',
  items: Array.from({ length: HUNDREDS }, (_, position) => inscription(position + 1)),
  complete: true,
};

function linkFor(kind: Parameters<typeof defaultCoinLink>[0], ref: string) {
  return defaultCoinLink(kind, ref);
}

beforeEach(() => {
  openInNewTab.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('a list asks for nothing')))
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the list behind a count', () => {
  it('is closed at first, under the SDK’s own words, and holds every asset in the SDK’s order', () => {
    render(<Cat21SentenceCounts counts={[COUNT]} linkFor={linkFor} testId="probe" />);
    const list = screen.getByTestId('probe');
    expect(list.tagName).toBe('DETAILS');
    expect(list.hasAttribute('open')).toBe(false);
    // A summary opens its list on a click and by the keyboard, in every browser.
    expect(screen.getByTestId('probe-label').tagName).toBe('SUMMARY');
    expect(screen.getByTestId('probe-label').textContent).toBe(COUNT.label);
    expect(screen.getAllByTestId('probe-row').map(row => row.textContent)).toEqual(
      COUNT.items.map(({ name }) => name)
    );
  });

  it('its rows can be scrolled by the keyboard, and are named by the heading', () => {
    render(<Cat21SentenceCounts counts={[COUNT]} linkFor={linkFor} testId="probe" />);
    const rows = screen.getByTestId('probe-rows');
    expect(rows.tabIndex).toBe(0);
    expect(rows.getAttribute('aria-label')).toBe(COUNT.label);
  });

  it('opens a page of the family on a click and asks for nothing before', () => {
    render(<Cat21SentenceCounts counts={[COUNT]} linkFor={linkFor} testId="probe" />);
    expect(openInNewTab).toHaveBeenCalledTimes(0);
    fireEvent.click(screen.getAllByTestId('probe-row')[1]);
    expect(openInNewTab.mock.calls).toEqual([[defaultCoinLink('inscription', inscriptionId(2))]]);
    expect(openInNewTab.mock.calls[0][0]).toMatch(/^https:\/\/ordpool\.space\//u);
    expect(vi.mocked(fetch).mock.calls).toEqual([]);
  });

  it('holds the whole id of an inscription that a statement shortens, and opens its page', () => {
    const id = `${'d3'.repeat(32)}i0`;
    const { statementDetails } = assetConsentRequest({
      network: Network.Mainnet,
      action: 'transfer',
      role: 'cat-utxo',
      outpoint: `${'ab'.repeat(32)}:0`,
      reason: 'additional-inscriptions',
      items: [
        {
          kind: 'inscription',
          id,
          text: `Inscription ${id}`,
          link: { kind: 'inscription', ref: id },
          destination: { kind: 'fee', vout: null, script: null, address: null },
        },
      ],
      moreRareSats: null,
      unchecked: null,
      reinscription: null,
    });
    expect(statementDetails.map(({ text }) => text)).toEqual([
      expect.stringContaining('Inscription d3d3d3d3…d3d3d3i0'),
    ]);
    render(
      <Cat21SentenceCounts
        counts={statementDetails.flatMap(({ counts }) => counts)}
        linkFor={linkFor}
        testId="probe"
      />
    );
    expect(screen.getByTestId('probe-label').textContent).toBe('Inscription d3d3d3d3…d3d3d3i0');
    const [row, ...others] = screen.getAllByTestId('probe-row');
    expect(others).toEqual([]);
    expect(row.textContent).toBe(`Inscription ${id}`);
    expect(row.title).toBe(id);
    fireEvent.click(row);
    expect(openInNewTab.mock.calls).toEqual([[defaultCoinLink('inscription', id)]]);
  });

  it('shows a name from the chain as text, without the characters nobody sees', () => {
    const turned = String.fromCodePoint(0x202e);
    const rune: NamedAsset = {
      kind: 'rune',
      id: 'DOG',
      name: `Rune DOG 5 ${turned}<img src=x>`,
      link: null,
    };
    render(
      <Cat21SentenceCounts
        counts={[{ label: '11 runes', kind: 'rune', items: [rune], complete: true }]}
        linkFor={linkFor}
        testId="probe"
      />
    );
    const [row] = screen.getAllByTestId('probe-row');
    expect(row.textContent).toBe(`Rune DOG 5${NBSP}${String.fromCodePoint(0xfffd)}<img src=x>`);
    expect(row.childElementCount).toBe(0);
  });

  it('one list per count, in the order the sentence has them', () => {
    const cats: SentenceCount = { ...COUNT, label: '12 cats', kind: 'cat', items: [] };
    render(<Cat21SentenceCounts counts={[COUNT, cats]} linkFor={linkFor} testId="probe" />);
    const [first, second] = screen.getAllByTestId('probe-label');
    expect([first.textContent, second.textContent]).toEqual([COUNT.label, cats.label]);
    expect(isBefore(first, second)).toBe(true);
  });
});

describe('a coin line that counts', () => {
  const assets: UtxoAssetDetail = {
    inscriptionIds: COUNT.items.map(({ id }) => id),
    runeNames: [],
    catIds: [],
    cats: [],
    catSat: null,
    rareSat: null,
    runeBalances: null,
    rareSats: [],
    moreRareSats: false,
    incomplete: false,
  };

  it('is a list with each inscription by its full id', () => {
    const [line, ...others] = coinAssetLines(assets, { linkFor });
    expect(others).toEqual([]);
    render(<Cat21CoinContentLine line={line} asset testId="probe" />);
    expect(screen.getByTestId('probe-label').textContent).toBe(line.text);
    const rows = screen.getAllByTestId('probe-row').map(row => row.textContent);
    expect(rows).toEqual(COUNT.items.map(({ name }) => name));
  });
});

describe('the coin of the window spec with the counted lists', () => {
  it('is read by the wallet’s own scan as hundreds of inscriptions and nothing else', async () => {
    const coin = countedCoin('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
    const routes = routesForCoinAnswers(coin.answers, {
      ordApiUrl: 'https://ord.example',
      cat21OrdApiUrl: 'https://cat21-ord.example',
      esploraApiUrl: 'https://electrs.example',
    });
    const read = await classifyOutpoint(coin.answers.outpoint, {
      ordApiUrl: 'https://ord.example',
      cat21OrdApiUrl: 'https://cat21-ord.example',
      contentScan: { network: Network.Mainnet },
      fetch: input => Promise.resolve(new Response(JSON.stringify(routes[urlOf(input)]))),
    });
    expect(read).toMatchObject({ rareSats: [], cats: [], moreRareSats: false, clean: false });
    expect(read.inscriptionIds).toEqual(coin.inscriptionIds);
    const [line] = coinAssetLines(assetDetailOfClassification(read), { linkFor });
    expect(line.text).toBe(coin.countLabel);
  });
});

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}
