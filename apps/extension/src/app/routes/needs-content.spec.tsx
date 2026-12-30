// @vitest-environment jsdom
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RouteUrls } from '@shared/route-urls';

import { NeedsContent } from './needs-content';
import type { PageWithContent } from './start-of-action';

const recipient = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const values = { recipient, amount: '0.0001', fee: '', symbol: 'BTC' };
const madeFor = { accountId: 'aabbccdd:0', networkId: 'mainnet' };
const send = { values, isSendingMax: false, madeFor };
const of = 'a'.repeat(64);
const reviewed = { ...send, tx: '0200000000', unsignedTx: '0200000000' };
const intent = { catId: 'a'.repeat(64), feeRate: 2 };

const sendForm = { opens: '/send/btc', with: null };
const activity = { opens: RouteUrls.Activity, with: null };
const home = { opens: RouteUrls.Home, with: null };
const itself = 'itself';

/** `WHY` stands for the reason: the wallet was locked, or the page was only loaded again. */
function startedAgain(opens: string, content: object = {}) {
  return { opens, with: { ...content, startAgain: 'WHY' } };
}

interface PageCase {
  page: PageWithContent;
  content: object;
  /** What opens after a lock or a reload, with the content the browser kept. */
  afterwards: typeof itself | { opens: string; with: unknown };
  /** What opens without content: another account or network, or nothing kept. */
  without: { opens: string; with: unknown };
}

/** What each page does after a lock, a reload and a changed account. */
const pages: PageCase[] = [
  { page: RouteUrls.SendBtcChooseFee, content: send, afterwards: itself, without: sendForm },
  {
    page: RouteUrls.SendBtcConfirmation,
    content: reviewed,
    afterwards: startedAgain(RouteUrls.SendBtcChooseFee, send),
    without: sendForm,
  },
  {
    page: RouteUrls.SentBtcTxSummary,
    content: { txId: 'aa', txLink: { blockchain: 'bitcoin', txid: 'aa' } },
    afterwards: itself,
    without: sendForm,
  },
  {
    page: RouteUrls.SendBtcError,
    content: { error: {}, isOutcomeUnknown: true },
    afterwards: itself,
    without: home,
  },
  // The result of a send that waited behind the password page (`page-after-unlock.ts`).
  {
    page: RouteUrls.SendBtcError,
    content: { isOutcomeUnknown: true, of },
    afterwards: itself,
    without: home,
  },
  {
    page: RouteUrls.SendBtcError,
    content: { late: 'failed', of },
    afterwards: itself,
    without: home,
  },
  {
    page: RouteUrls.SentBtcTxSummary,
    content: { late: 'sent', of, txid: of },
    afterwards: itself,
    without: sendForm,
  },
  {
    page: RouteUrls.IncreaseBtcFee,
    content: { txid: 'aa'.repeat(32) },
    afterwards: itself,
    without: activity,
  },
  {
    page: RouteUrls.Cat21MintConfirm,
    content: { intent },
    afterwards: startedAgain(RouteUrls.Cat21Mint),
    without: { opens: RouteUrls.Cat21Mint, with: null },
  },
  {
    page: RouteUrls.Cat21TransferConfirm,
    content: { intent, catNumber: 7, madeFor },
    afterwards: startedAgain(RouteUrls.Cat21Transfer, { prefilledCatNumber: 7, madeFor }),
    without: { opens: RouteUrls.Cat21Transfer, with: null },
  },
  {
    page: RouteUrls.Cat21CreateAskConfirm,
    content: { intent, catNumber: 0, madeFor },
    afterwards: startedAgain(RouteUrls.Cat21CreateAsk, { prefilledCatNumber: 0, madeFor }),
    without: { opens: RouteUrls.Cat21CreateAsk, with: null },
  },
  {
    page: RouteUrls.Cat21BuyConfirm,
    content: { intent },
    afterwards: startedAgain(RouteUrls.Cat21Buy),
    without: { opens: RouteUrls.Cat21Buy, with: null },
  },
  {
    page: RouteUrls.Cat21AcceptBidConfirm,
    content: { intent },
    afterwards: startedAgain(RouteUrls.Home),
    without: home,
  },
];

/** A page load of its own: the modules of the page start anew, as after a reload. */
async function loadPage() {
  vi.resetModules();
  const { currentPageLoad, noteUnlockedHere } = await import('@app/common/page-load');
  const { startOfAction } = await import('./start-of-action');
  return { currentPageLoad, noteUnlockedHere, startOfAction };
}

function opened(page: PageWithContent, start: { to: string; state: unknown } | null) {
  return { page, ...(start ? { opens: start.to, with: start.state } : { opens: itself }) };
}
function expected(page: PageWithContent, after: PageCase['afterwards'], why: string) {
  if (after === itself) return { page, opens: itself };
  return { page, ...JSON.parse(JSON.stringify(after).replace('WHY', why)) };
}

describe('a page that needs its content', () => {
  it.each(pages)('$page is shown with content of this page load', async ({ page, content }) => {
    const { currentPageLoad, startOfAction } = await loadPage();
    const start = startOfAction(page, { ...content, madeIn: currentPageLoad() });
    expect(opened(page, start)).toEqual({ page, opens: itself });
  });

  it.each(pages)('$page after a reload', async ({ page, content, afterwards }) => {
    const madeIn = (await loadPage()).currentPageLoad();
    const { startOfAction } = await loadPage();
    expect(opened(page, startOfAction(page, { ...content, madeIn }))).toEqual(
      expected(page, afterwards, 'reloaded')
    );
  });

  it.each(pages)('$page after a lock that loads the page again', async pageCase => {
    const { page, content, afterwards } = pageCase;
    const madeIn = (await loadPage()).currentPageLoad();
    const { noteUnlockedHere, startOfAction } = await loadPage();
    noteUnlockedHere();
    expect(opened(page, startOfAction(page, { ...content, madeIn }))).toEqual(
      expected(page, afterwards, 'locked')
    );
  });

  it.each(pages)('$page after a lock that leaves the page open', async pageCase => {
    const { page, content, afterwards } = pageCase;
    const { currentPageLoad, noteUnlockedHere, startOfAction } = await loadPage();
    const madeIn = currentPageLoad();
    noteUnlockedHere();
    expect(opened(page, startOfAction(page, { ...content, madeIn }))).toEqual(
      expected(page, afterwards, 'locked')
    );
  });

  it.each(pages)('$page without content', async ({ page, without }) => {
    const { startOfAction } = await loadPage();
    for (const state of [null, undefined, 'text', {}, { madeIn: 'x' }]) {
      expect(opened(page, startOfAction(page, state))).toEqual({ page, ...without });
    }
  });
});

describe(NeedsContent.name, () => {
  beforeEach(() => vi.resetModules());
  afterEach(cleanup);

  function Shown() {
    const { pathname, state } = useLocation();
    const navigate = useNavigate();
    return (
      <button onClick={() => void navigate(-1)}>{`${pathname} ${JSON.stringify(state)}`}</button>
    );
  }
  function open(entry: { pathname: string; search?: string; state?: unknown }) {
    render(
      <MemoryRouter initialEntries={['/before', entry]}>
        <Routes>
          <Route
            path={RouteUrls.Cat21MintConfirm}
            element={
              <NeedsContent page={RouteUrls.Cat21MintConfirm}>
                <p>The page itself</p>
              </NeedsContent>
            }
          />
          <Route path="*" element={<Shown />} />
        </Routes>
      </MemoryRouter>
    );
  }

  it('opens the start in place of the page', () => {
    open({ pathname: RouteUrls.Cat21MintConfirm, state: { intent, madeIn: 'before' } });
    expect(screen.queryByText('The page itself')).toBeNull();
    expect(screen.getByText('/cat21-mint {"startAgain":"reloaded"}')).toBeTruthy();
  });

  it('is not in the way back from there', () => {
    open({ pathname: RouteUrls.Cat21MintConfirm, state: { intent, madeIn: 'before' } });
    fireEvent.click(screen.getByText('/cat21-mint {"startAgain":"reloaded"}'));
    expect(screen.getByText('/before null')).toBeTruthy();
  });

  it("leaves the page of an agent's request, which reads it by its id", () => {
    open({ pathname: RouteUrls.Cat21MintConfirm, search: '?cat21RequestId=1' });
    expect(screen.getByText('The page itself')).toBeTruthy();
  });
});
