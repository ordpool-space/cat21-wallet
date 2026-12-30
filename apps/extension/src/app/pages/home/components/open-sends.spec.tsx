// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnSendLine } from '@shared/cat21/own-send-lines';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';

import { OpenSends } from './open-sends';

const asked = vi.hoisted(() => ({
  lines: vi.fn(),
  sendAgain: vi.fn(),
  close: vi.fn(),
  success: vi.fn(),
  account: { current: { fingerprint: 'aabbccdd', accountIndex: 0 } },
}));
vi.mock('@shared/cat21/send-messages', () => ({
  askOpenSends: (_connect: unknown, wallet: unknown): unknown => asked.lines(wallet),
  sendAgainOverPort: (_connect: unknown, wallet: unknown, txid: string): unknown =>
    asked.sendAgain(wallet, txid),
  closeLine: (_connect: unknown, wallet: unknown, txid: string): unknown =>
    asked.close(wallet, txid),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => asked.account.current,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ id: 'mainnet' }),
}));
vi.mock('@app/features/toasts/use-toast', () => ({ useToast: () => ({ success: asked.success }) }));

const WALLET = { accountId: 'aabbccdd:0', networkId: 'mainnet' };
const TXID = 'ab'.repeat(32);
const NOW = new Date(2026, 11, 24, 15, 0);
const AT = new Date(2026, 11, 24, 14, 20).getTime();

function unclear(changes: Partial<Extract<OwnSendLine, { state: 'unclear' }>> = {}): OwnSendLine {
  return {
    state: 'unclear',
    txid: TXID,
    at: AT,
    canSendAgain: false,
    minutes: 11,
    isFirstWaiting: false,
    ...changes,
  };
}

let listeners: Set<(changes: object, area: string) => void>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  listeners = new Set();
  vi.stubGlobal('chrome', {
    storage: {
      onChanged: {
        addListener: (listener: () => void) => listeners.add(listener),
        removeListener: (listener: () => void) => listeners.delete(listener),
      },
    },
  });
  asked.lines.mockResolvedValue([]);
  asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 0 };
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  const client = new QueryClient();
  function page() {
    return (
      <QueryClientProvider client={client}>
        <OpenSends />
      </QueryClientProvider>
    );
  }
  const shown = render(page());
  return {
    ...shown,
    text: () => shown.container.textContent,
    showAgain: () => shown.rerender(page()),
  };
}

async function opened(lines: OwnSendLine[]) {
  asked.lines.mockResolvedValue(lines);
  const shown = open();
  await waitFor(() => expect(shown.text()).not.toBe(''));
  return shown;
}

describe('the line on Home', () => {
  const other = 'cd'.repeat(32);
  const agree = 'You can send the same transaction again. It can go through only once.';

  it('is there while the browser is offline', async () => {
    onlineManager.setOnline(false);
    const { text } = await opened([unclear({ minutes: null })]);
    expect(text()).toContain('The wallet could not ask the network.');
  });

  it.each<[string, OwnSendLine[], string]>([
    ['under way', [{ state: 'sending', txid: TXID, at: AT }], 'A transaction is being sent.'],
    [
      'to be sent again',
      [unclear({ canSendAgain: true })],
      `The transaction from 14:20 may have been sent. ${agree}Send again`,
    ],
    [
      'to be sent again, without an answer of the network',
      [unclear({ canSendAgain: true, minutes: null })],
      `The transaction from 14:20 may have been sent. ${agree}Send again`,
    ],
    [
      'only to wait for',
      [unclear()],
      'The transaction from 14:20 may have been sent. Wait about 11 minutes before you send again. If the network does not know it by then, its coins are free again.',
    ],
    [
      'only to wait for, one minute',
      [unclear({ minutes: 1 })],
      'The transaction from 14:20 may have been sent. Wait about 1 minute before you send again. If the network does not know it by then, its coins are free again.',
    ],
    [
      'without an answer of the network',
      [unclear({ minutes: null })],
      'The transaction from 14:20 may have been sent. The wallet could not ask the network. It asks again while this page is open.',
    ],
    [
      'a higher fee',
      [unclear({ isFirstWaiting: true })],
      'The higher fee from 14:20 may have been sent. The first transaction is still waiting for a block.',
    ],
    [
      'of another day',
      [unclear({ at: new Date(2026, 11, 23, 9, 5).getTime(), isFirstWaiting: true })],
      'The higher fee from Dec 23rd, 09:05 may have been sent. The first transaction is still waiting for a block.',
    ],
    [
      'one of two',
      [unclear({ isFirstWaiting: true }), unclear({ txid: other })],
      'The higher fee from 14:20 may have been sent. The first transaction is still waiting for a block. 1 more transaction may have been sent.',
    ],
    [
      'one of three',
      [
        unclear({ isFirstWaiting: true }),
        unclear({ txid: other }),
        unclear({ txid: 'ef'.repeat(32) }),
      ],
      'The higher fee from 14:20 may have been sent. The first transaction is still waiting for a block. 2 more transactions may have been sent.',
    ],
    [
      'whose coins are free',
      [{ state: 'freed', txid: TXID, at: AT }],
      'The network does not know the transaction from 14:20. Its coins can be used again.Close',
    ],
  ])('says it: %s', async (_label, lines, text) => {
    const { text: shown } = await opened(lines);
    expect(shown()).toBe(text);
  });

  it('is not there without such a transaction, nor before the first answer', async () => {
    const answer = Promise.withResolvers<OwnSendLine[]>();
    asked.lines.mockReturnValueOnce(answer.promise);
    const { text } = open();
    expect(text()).toBe('');
    await act(async () => {
      answer.resolve([]);
      await answer.promise;
    });
    expect(text()).toBe('');
    expect(asked.lines).toHaveBeenCalledWith(WALLET);
  });

  it('says when it cannot be known, and asks again on a press', async () => {
    asked.lines.mockRejectedValueOnce(new Error('unreadable'));
    const { text } = open();
    await waitFor(() =>
      expect(text()).toBe(
        'The wallet could not check whether an earlier transaction was sent.Try again'
      )
    );
    fireEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(text()).toBe(''));
  });

  it('follows the records as the service worker writes them', async () => {
    const { text } = await opened([{ state: 'sending', txid: TXID, at: AT }]);
    asked.lines.mockResolvedValue([]);
    act(() => listeners.forEach(tell => tell({ [OWN_SENDS_KEY]: {} }, 'session')));
    await waitFor(() => expect(text()).toBe(''));
  });

  it('asks again each minute, but not while Home is hidden', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    async function minutesPass(count: number) {
      await act(() => vi.advanceTimersByTimeAsync(count * 60_000));
    }
    open();
    await minutesPass(0);
    expect(asked.lines).toHaveBeenCalledTimes(1);
    await minutesPass(1);
    expect(asked.lines).toHaveBeenCalledTimes(2);
    focusManager.setFocused(false);
    await minutesPass(5);
    expect(asked.lines).toHaveBeenCalledTimes(2);
  });

  it('shows another account only its own', async () => {
    const { showAgain, text } = await opened([unclear()]);
    asked.lines.mockResolvedValue([]);
    asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 1 };
    showAgain();
    expect(text()).toBe('');
    await waitFor(() =>
      expect(asked.lines).toHaveBeenLastCalledWith({ ...WALLET, accountId: 'aabbccdd:1' })
    );
  });

  it('closes the line of free coins', async () => {
    const { text } = await opened([{ state: 'freed', txid: TXID, at: AT }]);
    asked.close.mockResolvedValue(undefined);
    asked.lines.mockResolvedValue([]);
    fireEvent.click(screen.getByText('Close'));
    await waitFor(() => expect(text()).toBe(''));
    expect(asked.close).toHaveBeenCalledWith(WALLET, TXID);
  });
});

describe('"Send again"', () => {
  const turnedDown =
    'The network did not take the transaction this time. It may still have been sent earlier.';

  it('sends this transaction once for two presses, and says that it was sent', async () => {
    const { text } = await opened([unclear({ canSendAgain: true })]);
    const answer = Promise.withResolvers<string>();
    asked.sendAgain.mockReturnValueOnce(answer.promise);
    fireEvent.click(screen.getByText('Send again'));
    fireEvent.click(screen.getByText('Send again'));
    expect(asked.sendAgain.mock.calls).toEqual([[WALLET, TXID]]);
    asked.lines.mockResolvedValue([]);
    answer.resolve(TXID);
    await waitFor(() => expect(text()).toBe(''));
    expect(asked.success).toHaveBeenCalledWith('The transaction was sent.');
  });

  it('says that the network did not take it, and the line stays', async () => {
    const { text } = await opened([unclear({ canSendAgain: true })]);
    asked.sendAgain.mockRejectedValueOnce(new Error('broadcast HTTP 400: dust'));
    fireEvent.click(screen.getByText('Send again'));
    await waitFor(() => expect(text()).toContain(turnedDown));
    expect(text()).toContain('may have been sent. You can send');
    expect(asked.success).not.toHaveBeenCalled();
  });

  it('says the same when it is told with the earlier try', async () => {
    const { text } = await opened([unclear({ canSendAgain: true })]);
    const cause = new Error(
      'broadcast HTTP 400: sendrawtransaction RPC error: {"code":-26,"message":"min relay fee not met"}'
    );
    asked.sendAgain.mockRejectedValueOnce(new BroadcastOutcomeUnknownError('open', { cause }));
    fireEvent.click(screen.getByText('Send again'));
    await waitFor(() => expect(text()).toContain(turnedDown));
    expect(text()).toContain('may have been sent. You can send');
  });

  it('adds nothing when it is unknown again', async () => {
    const { text } = await opened([unclear({ canSendAgain: true })]);
    asked.sendAgain.mockRejectedValueOnce(new BroadcastOutcomeUnknownError('broken'));
    const before = text();
    fireEvent.click(screen.getByText('Send again'));
    await waitFor(() => expect(asked.lines).toHaveBeenCalledTimes(2));
    expect(text()).toBe(before);
    expect(asked.success).not.toHaveBeenCalled();
  });
});
