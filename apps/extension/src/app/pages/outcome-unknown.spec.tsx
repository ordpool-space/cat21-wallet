// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import type { ReactNode } from 'react';
import { useDispatch } from 'react-redux';
import { Route, Routes, useLocation } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { switchToSecondAccount, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { walletOfSend } from '@tests/unit/wallet-of-send';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { errorPageState, requestErrorState } from '@shared/cat21/outcome-unknown';
import { SendRefusedError } from '@shared/cat21/send-refusals';

import { ToastsProvider } from '@app/features/toasts/toasts-provider';
import { useToast } from '@app/features/toasts/use-toast';

import { RequestError } from './request-error/request-error';
import { RpcSignPsbtSummary } from './rpc-sign-psbt/rpc-sign-psbt-summary';
import { BroadcastError } from './send/broadcast-error/broadcast-error';
import { BtcSentSummary } from './send/sent-summary/btc-sent-summary';

// These pages derive no key.
vi.mock('@app/common/hooks/use-key-actions', () => ({ useKeyActions: () => ({}) }));

/**
 * Every page that ends an approval whose transaction was not surely sent. The dialogs of
 * a mint, a sent cat and an accepted bid are in cat21-rpc.service.spec.ts, the toast of
 * "Increase fee" in use-btc-increase-fee.spec.tsx; an ask and a bid send no transaction.
 */

/** The wallet, account and network of the send, which the window is on. */
const of = walletOfSend();
const refused = new SendRefusedError('coin-already-spent');

const elsewhere =
  'The wallet may be on another account or network now. Go back to the one you sent from before you check.';

const pages = [
  {
    way: 'a send',
    page: <BroadcastError />,
    stateOf: (error: Error) => errorPageState(error, of),
    button: 'Go home',
    otherError: [
      'Unhappy user interface cloud',
      'There was an error broadcasting your transaction',
      'Unable to broadcast transaction',
      refused.message,
    ],
  },
  {
    way: 'sendTransfer',
    page: <BroadcastError showInSheet />,
    stateOf: (error: Error) => errorPageState(error, of),
    button: 'Go home',
    otherError: [
      'Dialog',
      'Dialog description',
      'Error',
      'Close',
      'Unhappy user interface cloud',
      'There was an error broadcasting your transaction',
      'Unable to broadcast transaction',
      refused.message,
    ],
  },
  {
    way: 'signPsbt',
    page: <RequestError />,
    stateOf: (error: Error) => requestErrorState(error, error.message, of),
    button: 'Close window',
    otherError: [
      'Error',
      'Failed to broadcast',
      refused.message,
      'Please report issue to requesting app',
      'Close window',
    ],
  },
];

afterEach(cleanup);

function open(page: ReactNode, state: unknown) {
  const Wrapper = walletWrapper({ initialEntries: [{ pathname: '/ended', state }] });
  render(
    <Wrapper>
      <ToastsProvider>
        <Routes>
          <Route path="/" element={<p>Home page</p>} />
          <Route path="/ended" element={page} />
        </Routes>
        <Window />
      </ToastsProvider>
    </Wrapper>
  );
}
let kept: unknown;
let switchAccount: () => void;
/** What the history keeps of the page, and the account switch of the window. */
function Window() {
  const dispatch = useDispatch();
  kept = useLocation().state;
  switchAccount = () => void dispatch(switchToSecondAccount);
  return null;
}

/**
 * Every text shown in reading order, and the names of pictures and buttons. Only the label of
 * the place of the toasts is left out, which the app has on every page; a toast in it is read.
 */
function shownTexts() {
  const elements = [...document.body.querySelectorAll('*:not(style)')].filter(
    element => !element.matches('[role="region"][aria-label^="Notifications"]')
  );
  return elements.flatMap(element => [
    ...[...element.childNodes].flatMap(node =>
      node.nodeType === Node.TEXT_NODE && node.textContent?.trim() ? [node.textContent] : []
    ),
    ...['alt', 'aria-label', 'title'].flatMap(name => element.getAttribute(name) || []),
  ]);
}

it('reads a toast beside the page as well', () => {
  // The window of the unit tests draws no frames.
  Object.assign(window, {
    requestAnimationFrame: (draw: () => void) => setTimeout(draw, 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  function Told() {
    const toast = useToast();
    return <button onClick={() => toast.success('A toast')}>Tell</button>;
  }
  open(<Told />, null);
  expect(shownTexts()).toEqual(['Tell']);
  fireEvent.click(screen.getByRole('button'));
  expect(shownTexts()).toContain('A toast');
});

describe.each(pages)('the page after $way', ({ page, stateOf, button, otherError }) => {
  it('says that the transaction may have been sent when that is not known', () => {
    open(page, stateOf(new BroadcastOutcomeUnknownError('HTTP 502: an error, it failed')));
    expect(screen.getByText('The transaction may have been sent')).toBeTruthy();
    expect(
      screen.getByText(
        'Check your activity before you try again. If you send again now, you could pay twice.'
      )
    ).toBeTruthy();
    expect(screen.getByText(button)).toBeTruthy();
    expect(shownTexts().join('\n')).not.toMatch(/error|unable|failed/iu);
  });

  it('says so too once it was loaded again', () => {
    open(page, structuredClone(stateOf(new BroadcastOutcomeUnknownError('no answer'))));
    expect(screen.getByText('The transaction may have been sent')).toBeTruthy();
  });

  const unknown = stateOf(new BroadcastOutcomeUnknownError('no answer'));

  it('says below it when the wallet is on another account than at the send', () => {
    open(page, unknown);
    expect(kept).toEqual(unknown);
    expect(unknown).toMatchObject({ isOutcomeUnknown: true, of });
    expect(screen.queryByText(elsewhere)).toBeNull();
    act(() => switchAccount());
    expect(screen.getByText(elsewhere)).toBeTruthy();
    expect(screen.getByText('The transaction may have been sent')).toBeTruthy();
  });

  it.each(['', 'ab'.repeat(32)])(
    'says below it too when it is not known to be the same one: "%s"',
    of => {
      open(page, { isOutcomeUnknown: true, of });
      expect(screen.getByText('The transaction may have been sent')).toBeTruthy();
      expect(screen.getByText(elsewhere)).toBeTruthy();
      expect(kept).toEqual({ isOutcomeUnknown: true, of });
    }
  );

  it.each([null, {}, { isOutcomeUnknown: 'true' }, { of: 'ab'.repeat(32) }])(
    'is the home page when nobody told it an outcome: %j',
    state => {
      open(page, state);
      expect(shownTexts()).toEqual(['Home page']);
    }
  );

  it('shows any other error as it is', () => {
    open(page, stateOf(refused));
    expect(shownTexts()).toEqual(otherError);
  });
});

it.each([
  ['page', false],
  ['sheet', true],
])('the %s after a send leads home when its outcome is unknown', (_label, showInSheet) => {
  open(
    <BroadcastError showInSheet={showInSheet} />,
    errorPageState(new BroadcastOutcomeUnknownError('no answer'), of)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Go home' }));
  expect(screen.getByText('Home page')).toBeTruthy();
});

describe.each([
  ['a send that failed', <BroadcastError key={1} />],
  ['a send', <BtcSentSummary key={2} />],
  ['a request that failed', <RequestError key={3} />],
  ['a request', <RpcSignPsbtSummary key={4} />],
])('the page after %s whose own page was gone by then', (_, page) => {
  const txid = 'ab'.repeat(32);

  it.each([
    [{ late: 'sent', txid }, ['The transaction was sent.', txid]],
    [{ late: 'sent' }, ['The transaction was sent.']],
    [{ late: 'failed' }, ['The transaction was not sent.']],
  ])('says it in its own words: %j', (late, texts) => {
    open(page, { ...late, of });
    expect(shownTexts()).toEqual([...texts, 'Go home']);
    act(() => switchAccount());
    expect(shownTexts()).toEqual([...texts, elsewhere, 'Go home']);
    fireEvent.click(screen.getByRole('button', { name: 'Go home' }));
    expect(screen.getByText('Home page')).toBeTruthy();
  });
});

it('the page after a send names the transaction that may have been sent, when it is known', () => {
  const txid = 'ab'.repeat(32);
  open(<BroadcastError />, { isOutcomeUnknown: true, of, txid });
  expect(screen.getByText('The transaction may have been sent')).toBeTruthy();
  expect(screen.getByText(txid)).toBeTruthy();
});
