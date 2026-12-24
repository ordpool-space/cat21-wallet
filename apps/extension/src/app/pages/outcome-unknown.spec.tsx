// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, describe, expect, it } from 'vitest';

import { errorPageState, requestErrorState } from '@shared/cat21/outcome-unknown';
import { SendRefusedError } from '@shared/cat21/send-refusals';

import { RequestError } from './request-error/request-error';
import { BroadcastError } from './send/broadcast-error/broadcast-error';

/**
 * Every page that ends an approval whose transaction was not surely sent. The dialogs of
 * a mint, a sent cat and an accepted bid are in cat21-rpc.service.spec.ts, the toast of
 * "Increase fee" in use-btc-increase-fee.spec.tsx; an ask and a bid send no transaction.
 */

const refused = new SendRefusedError('coin-already-spent');

const pages = [
  {
    way: 'a send',
    page: <BroadcastError />,
    stateOf: errorPageState,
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
    stateOf: errorPageState,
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
    stateOf: (error: Error) => requestErrorState(error, error.message),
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
  render(
    <MemoryRouter initialEntries={[{ pathname: '/ended', state }]}>
      <Routes>
        <Route path="/" element={<p>Home page</p>} />
        <Route path="/ended" element={page} />
      </Routes>
    </MemoryRouter>
  );
}

/** Every text shown in reading order, and the names of pictures and buttons. */
function shownTexts() {
  return [...document.body.querySelectorAll('*:not(style)')].flatMap(element => [
    ...[...element.childNodes].flatMap(node =>
      node.nodeType === Node.TEXT_NODE && node.textContent?.trim() ? [node.textContent] : []
    ),
    ...['alt', 'aria-label', 'title'].flatMap(name => element.getAttribute(name) || []),
  ]);
}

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
    errorPageState(new BroadcastOutcomeUnknownError('no answer'))
  );
  fireEvent.click(screen.getByRole('button', { name: 'Go home' }));
  expect(screen.getByText('Home page')).toBeTruthy();
});
