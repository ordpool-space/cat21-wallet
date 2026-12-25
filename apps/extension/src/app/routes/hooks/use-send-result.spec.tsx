// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { useDispatch } from 'react-redux';
import { Route, Routes, useLocation } from 'react-router';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { switchToSecondAccount, walletWrapper } from '@tests/unit/psbt-signing-wallet';
import { walletOfSend } from '@tests/unit/wallet-of-send';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SendResult } from '@shared/cat21/outcome-unknown';

import { useDeliberatePress } from '@app/features/shown-fee/use-deliberate-press';
import { KeptToast } from '@app/features/toasts/kept-toast';
import { ToastsProvider } from '@app/features/toasts/toasts-provider';

import { useSendResult } from './use-send-result';

/** The pages, the message and the button are the real ones; the sender is the shortest there is. */

const elsewhere =
  'The wallet may be on another account or network now. Go back to the one you sent from before you check.';
const of = walletOfSend();
const txid = 'ab'.repeat(32);
const otherTxid = 'cd'.repeat(32);

let send: ReturnType<typeof useSendResult>;
let switchAccount: () => void;
const onConfirm = vi.fn();

function Sender() {
  send = useSendResult();
  return <p>The page of the send</p>;
}
function OtherSend() {
  const { isHeld, pressProps } = useDeliberatePress('the other transaction');
  return (
    <button disabled={isHeld} {...pressProps(onConfirm)}>
      Confirm
    </button>
  );
}
function Pages({ isSending }: { isSending: boolean }) {
  const dispatch = useDispatch();
  const { pathname } = useLocation();
  switchAccount = () => void dispatch(switchToSecondAccount);
  return (
    <>
      <KeptToast />
      <p>at {pathname}</p>
      {isSending ? <Sender /> : <OtherSend />}
    </>
  );
}
/** The send began on its page; `leave` opens the review of another one in its place. */
function begin() {
  const Wrapper = walletWrapper();
  function app(isSending: boolean) {
    return (
      <Wrapper>
        <ToastsProvider>
          <Routes>
            <Route path="*" element={<Pages isSending={isSending} />} />
          </Routes>
        </ToastsProvider>
      </Wrapper>
    );
  }
  const { rerender } = render(app(true));
  return { leave: () => rerender(app(false)), comeBack: () => rerender(app(true)) };
}
function tell(late: Partial<SendResult>) {
  let isTold = false;
  act(() => {
    isTold = send.tellLate('/send/btc/error', { result: 'sent', of, ...late });
  });
  return isTold;
}
function pass(ms: number) {
  act(() => void vi.advanceTimersByTime(ms));
}
function confirmButton() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' });
}

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  onConfirm.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('leaves the result to the page of the send while that is open', () => {
  begin();
  expect(tell({})).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('');
});

it.each([
  ['sent', { result: 'sent', txid }, ['The transaction was sent.', txid]],
  [
    'unknown',
    { result: 'unknown', txid },
    ['The transaction may have been sent. Check your activity before you try again.', txid],
  ],
  ['failed', { result: 'failed', txid }, ['The transaction was not sent.']],
] as const)('says "%s" above the page that is open by then, and opens none', (_, late, texts) => {
  begin().leave();
  expect(tell(late)).toBe(true);
  expect(screen.getByRole('status').textContent).toBe(`${texts.join('')}Close`);
  expect(screen.getByText('at /')).toBeTruthy();
  expect(confirmButton()).toBeTruthy();
});

it('names the wallet, account and network of the click, and says when it is another one', () => {
  const { leave } = begin();
  expect(send.sentFrom()).toBe(of);
  leave();
  tell({ txid });
  expect(screen.queryByText(elsewhere)).toBeNull();
  act(() => switchAccount());
  expect(screen.getByText('The transaction was sent.')).toBeTruthy();
  expect(screen.getByText(elsewhere)).toBeTruthy();
});

it('says so of a send from another account than the open one at once', () => {
  begin().leave();
  tell({ txid, of: 'cd'.repeat(32) });
  expect(screen.getByText(elsewhere)).toBeTruthy();
});

it('says each of two results, also without a txid, until the person closes them', () => {
  begin().leave();
  tell({ result: 'failed' });
  tell({ result: 'failed' });
  tell({ txid });
  tell({ txid: otherTxid });
  expect(screen.getAllByText('The transaction was not sent.')).toHaveLength(2);
  expect(screen.getAllByText('The transaction was sent.')).toHaveLength(2);
  expect(screen.getByText(txid)).toBeTruthy();
  expect(screen.getByText(otherTxid)).toBeTruthy();
  pass(600_000);
  expect(screen.getAllByText('The transaction was not sent.')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('status').textContent).toBe('');
});

it('has one line for a transaction that may have been sent and then was', () => {
  begin().leave();
  tell({ result: 'unknown', txid });
  tell({ result: 'sent', txid });
  expect(screen.getByRole('status').textContent).toBe(`The transaction was sent.${txid}Close`);
});

it.each([
  ['the same transaction', 'sent', txid, ''],
  ['another transaction', 'sent', otherTxid, 'stays'],
  ['the same transaction, whose result is not known', 'unknown', txid, 'stays'],
] as const)('ends or keeps a line when the page of a send tells %s', (_, result, told, then) => {
  const { leave, comeBack } = begin();
  leave();
  tell({ result: 'unknown', txid });
  comeBack();
  expect(tell({ result, txid: told })).toBe(false);
  expect(screen.getByRole('status').textContent?.includes(txid)).toBe(then === 'stays');
});

it('holds the button that confirms for a second at every new message, for a key too', () => {
  begin().leave();
  pass(1_000);
  expect(confirmButton().disabled).toBe(false);
  // A press before the message counts.
  fireEvent.click(confirmButton(), { detail: 1 });
  expect(onConfirm).toHaveBeenCalledTimes(1);

  for (const id of [txid, otherTxid]) {
    tell({ txid: id });
    expect(confirmButton().disabled).toBe(true);
    pass(999);
    // A browser clicks the button for Enter and for the space bar, unless it is disabled.
    confirmButton().click();
    fireEvent.click(confirmButton(), { detail: 1 });
    expect(confirmButton().disabled).toBe(true);
    pass(1);
    expect(confirmButton().disabled).toBe(false);
  }
  expect(onConfirm).toHaveBeenCalledTimes(1);
  fireEvent.click(confirmButton(), { detail: 1 });
  expect(onConfirm).toHaveBeenCalledTimes(2);
});
