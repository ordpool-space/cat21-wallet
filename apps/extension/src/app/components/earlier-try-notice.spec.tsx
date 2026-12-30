// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { foreignKey } from '@tests/unit/psbt-signing-wallet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OwnSendLine, TriesToScript } from '@shared/cat21/own-send-lines';
import { OWN_SENDS_KEY } from '@shared/storage/own-sends-keys';

import { type NextSend, useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';

import { EarlierTryNotice } from './earlier-try-notice';

/** The service worker's answers, and the wallet the window shows. */
const asked = vi.hoisted(() => ({
  lines: vi.fn(),
  tries: vi.fn(),
  account: { current: { fingerprint: 'aabbccdd', accountIndex: 0 } },
  network: { current: { id: 'mainnet', chain: { bitcoin: { mode: 'mainnet' } } } },
}));
vi.mock('@shared/cat21/send-messages', () => ({
  askOpenSends: (_connect: unknown, wallet: unknown): unknown => asked.lines(wallet),
  askTriesTo: (_connect: unknown, wallet: unknown, script: string): unknown =>
    asked.tries(wallet, script),
}));
vi.mock('@app/store/accounts/account', () => ({
  useCurrentAccountId: () => asked.account.current,
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => asked.network.current,
}));

const ALICE = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const ALICE_SCRIPT = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
/** Another address of mainnet. */
const BOB = btc.p2wpkh(foreignKey.publicKey).address ?? '';
const BOB_SCRIPT = hex.encode(btc.OutScript.encode(btc.Address(btc.NETWORK).decode(BOB)));
const FIRST = 'ab'.repeat(32);
const SECOND = 'cd'.repeat(32);

const MINT =
  'An earlier transaction to this address may have been sent. Check your activity before you mint again.';
const MINT_BOX = 'I know that this may be a second mint';
const PAYMENT = 'The transaction may have been sent. Check your activity before you try again.';
const PAYMENT_BOX = 'I know that this may be a second payment';
const UNREADABLE = 'The wallet could not check whether an earlier transaction was sent.';

function onHome(...txids: string[]): OwnSendLine[] {
  return txids.map(txid => ({ state: 'sending', txid, at: 1 }));
}

/** What the service worker answers from now on. */
function answers(lines: OwnSendLine[], tries: Partial<TriesToScript>) {
  asked.lines.mockResolvedValue(lines);
  asked.tries.mockResolvedValue({ open: [], ended: [], ...tries });
}

let listeners: Set<(changes: object, area: string) => void>;
beforeEach(() => {
  listeners = new Set();
  vi.stubGlobal('chrome', {
    storage: {
      onChanged: {
        addListener: (listener: () => void) => listeners.add(listener),
        removeListener: (listener: () => void) => listeners.delete(listener),
      },
    },
  });
  asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 0 };
  asked.network.current = { id: 'mainnet', chain: { bitcoin: { mode: 'mainnet' } } };
  answers([], {});
  named = null;
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

/** What the window named at the last click. */
let named: string[] | null = null;
/** What the click does, whatever the button allows. */
let spend: () => string[];

interface WindowProps {
  next: NextSend;
  recipients?: string[];
  isPaused?: boolean;
}
function Window({ next, recipients = [ALICE], isPaused = false }: WindowProps) {
  const earlier = useEarlierTries({ recipients, next, isPaused });
  spend = earlier.spendTick;
  return (
    <>
      <EarlierTryNotice earlier={earlier} next={next} />
      <button
        type="button"
        disabled={earlier.holdsSend}
        onClick={() => (named = earlier.spendTick())}
      >
        Go
      </button>
    </>
  );
}

function open(props: WindowProps) {
  const client = new QueryClient();
  function page(changes: Partial<WindowProps> = {}) {
    return (
      <QueryClientProvider client={client}>
        <Window {...props} {...changes} />
      </QueryClientProvider>
    );
  }
  const shown = render(page());
  return { showAgain: (changes?: Partial<WindowProps>) => shown.rerender(page(changes)) };
}

function said() {
  return screen.queryByTestId(SharedComponentsSelectors.EarlierTry)?.textContent ?? null;
}
function box() {
  return screen.queryByRole<HTMLInputElement>('checkbox');
}
function isHeld() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Go' }).disabled;
}
async function isSaid(text: string | null) {
  await waitFor(() => expect(said()).toBe(text));
}
/** All answers are in. */
async function isAnswered(times = 1) {
  await waitFor(() => expect(asked.tries).toHaveBeenCalledTimes(times));
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}
async function recordsChange() {
  await act(async () => {
    for (const listener of listeners) listener({ [OWN_SENDS_KEY]: {} }, 'session');
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
function tickBox() {
  const found = box();
  expect(found?.checked).toBe(false);
  if (found) fireEvent.click(found);
  expect(box()?.checked).toBe(true);
}

describe('the click after the tick', () => {
  it('names the transactions the window showed, and those only once', async () => {
    answers([], { open: [FIRST, SECOND] });
    open({ next: 'mint' });
    await isSaid(`${MINT}${MINT_BOX}`);
    tickBox();
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(named).toEqual([FIRST, SECOND]);
    expect(box()?.checked).toBe(false);
  });

  it('names nothing without the tick', async () => {
    answers([], { open: [FIRST] });
    open({ next: 'mint' });
    await isSaid(`${MINT}${MINT_BOX}`);
    act(() => {
      expect(spend()).toEqual([]);
    });
  });

  it.each([
    ['nothing without an earlier one', false],
    ['nothing when the wallet could not read which there are', true],
  ])('names %s', async (_label, isUnreadable) => {
    if (isUnreadable) asked.tries.mockRejectedValue(new Error('no answer'));
    open({ next: 'mint' });
    await isAnswered();
    if (isUnreadable) {
      await isSaid(`${UNREADABLE}${MINT_BOX}`);
      tickBox();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(named).toEqual([]);
  });
});

describe('before the next one leaves, an earlier transaction that may have been sent', () => {
  it.each<[string, NextSend, OwnSendLine[], string[], string | null, string | null]>([
    ['a mint, nothing earlier', 'mint', [], [], null, null],
    ['a mint to the same address', 'mint', onHome(FIRST), [FIRST], MINT, MINT_BOX],
    ['a mint, the earlier one to another address', 'mint', onHome(FIRST), [], null, null],
    ['a mint, over on Home only', 'mint', [], [FIRST], MINT, MINT_BOX],
    ['a payment, nothing earlier', 'payment', [], [], null, null],
    ['a payment to the same address', 'payment', onHome(FIRST), [FIRST], PAYMENT, PAYMENT_BOX],
    ['a payment, over on Home only', 'payment', [], [FIRST], PAYMENT, PAYMENT_BOX],
    ['a payment to another address', 'payment', onHome(FIRST), [], PAYMENT, null],
    ['one to each', 'payment', onHome(SECOND, FIRST), [FIRST], PAYMENT, PAYMENT_BOX],
    ['a signature, nothing earlier', 'signature', [], [], null, null],
    ['a signature, to another address', 'signature', onHome(FIRST), [], null, null],
  ])('%s', async (_, next, lines, open_, notice, label) => {
    answers(lines, { open: open_ });
    open({ next });
    expect(isHeld()).toBe(true);
    await isAnswered();
    expect(said()).toBe(notice === null ? null : `${notice}${label ?? ''}`);
    expect(box()?.labels?.[0].textContent ?? null).toBe(label);
    expect(isHeld()).toBe(label !== null);
    if (label) tickBox();
    expect(isHeld()).toBe(false);
    const wallet = { accountId: 'aabbccdd:0', networkId: 'mainnet' };
    expect(asked.tries.mock.calls).toEqual([[wallet, ALICE_SCRIPT]]);
    expect(asked.lines.mock.calls).toEqual([[wallet]]);
  });

  it.each<[NextSend, string]>([
    ['mint', MINT_BOX],
    ['payment', PAYMENT_BOX],
  ])('that cannot be read, before a %s: the same box', async (next, label) => {
    asked.tries.mockRejectedValue(new Error('unreadable'));
    open({ next });
    await isSaid(`${UNREADABLE}${label}`);
    expect(isHeld()).toBe(true);
    tickBox();
    expect(isHeld()).toBe(false);
  });

  it('that could not be read stays said, with its tick, while it is asked again', async () => {
    asked.tries.mockRejectedValue(new Error('unreadable'));
    open({ next: 'mint' });
    await isSaid(`${UNREADABLE}${MINT_BOX}`);
    tickBox();

    const next = Promise.withResolvers<TriesToScript>();
    asked.tries.mockReturnValue(next.promise);
    await recordsChange();
    expect(asked.tries).toHaveBeenCalledTimes(2);
    expect(said()).toBe(`${UNREADABLE}${MINT_BOX}`);
    expect(box()?.checked).toBe(true);
    expect(isHeld()).toBe(false);

    next.resolve({ open: [FIRST], ended: [] });
    await isSaid(`${MINT}${MINT_BOX}`);
    expect(box()?.checked).toBe(false);
    expect(isHeld()).toBe(true);
  });

  it('a signature that pays the same address: the notice, and no box', async () => {
    answers(onHome(FIRST), { open: [FIRST] });
    open({ next: 'signature' });
    await isSaid(PAYMENT);
    expect(box()).toBeNull();
  });

  it.each([
    ['the first', [ALICE, BOB]],
    ['the last, and named twice', [BOB, ALICE, ALICE]],
  ])('one of several recipients is enough: %s', async (_, recipients) => {
    asked.lines.mockResolvedValue(onHome(FIRST));
    asked.tries.mockImplementation((_wallet: unknown, script: string) =>
      Promise.resolve({ open: script === ALICE_SCRIPT ? [FIRST] : [], ended: [] })
    );
    open({ next: 'payment', recipients });
    await isSaid(`${PAYMENT}${PAYMENT_BOX}`);
    expect(isHeld()).toBe(true);
    expect(asked.tries.mock.calls.map(([, script]) => script).sort()).toEqual(
      [ALICE_SCRIPT, BOB_SCRIPT].sort()
    );
  });

  it('holds nothing back while the browser is offline', async () => {
    onlineManager.setOnline(false);
    open({ next: 'payment' });
    await waitFor(() => expect(isHeld()).toBe(false));
    expect(asked.tries).toHaveBeenCalledTimes(1);
  });

  it.each([[[]], [['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx']], [['no address']]])(
    'is not asked for without an address of this network (%s)',
    async recipients => {
      open({ next: 'mint', recipients });
      await act(() => new Promise(resolve => setTimeout(resolve, 0)));
      expect(isHeld()).toBe(false);
      expect(asked.lines).not.toHaveBeenCalled();
      expect(asked.tries).not.toHaveBeenCalled();
    }
  );
});

describe('the tick', () => {
  async function openTicked() {
    answers(onHome(FIRST), { open: [FIRST] });
    const shown = open({ next: 'mint' });
    await isSaid(`${MINT}${MINT_BOX}`);
    tickBox();
    return shown;
  }

  it('stays while the answer is the same', async () => {
    await openTicked();
    await recordsChange();
    expect(asked.tries).toHaveBeenCalledTimes(2);
    expect(box()?.checked).toBe(true);
    expect(isHeld()).toBe(false);
  });

  it('is for one click', async () => {
    await openTicked();
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(box()?.checked).toBe(false);
    expect(isHeld()).toBe(true);
  });

  it('goes when another transaction may have been sent', async () => {
    await openTicked();
    answers(onHome(SECOND, FIRST), { open: [SECOND, FIRST] });
    await recordsChange();
    await waitFor(() => expect(box()?.checked).toBe(false));
    expect(isHeld()).toBe(true);
  });

  it('goes when the records cannot be read any more', async () => {
    await openTicked();
    asked.lines.mockRejectedValue(new Error('unreadable'));
    await recordsChange();
    await isSaid(`${UNREADABLE}${MINT_BOX}`);
    expect(box()?.checked).toBe(false);
    expect(isHeld()).toBe(true);
  });

  it.each<[string, () => void, () => void]>([
    [
      'account',
      () => (asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 1 }),
      () => (asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 0 }),
    ],
    [
      'network',
      () => (asked.network.current = { ...asked.network.current, id: 'another' }),
      () => (asked.network.current = { ...asked.network.current, id: 'mainnet' }),
    ],
  ])('goes with another %s, and does not come back with the first', async (_, change, back) => {
    const { showAgain } = await openTicked();
    change();
    showAgain();
    expect(isHeld()).toBe(true);
    await waitFor(() => expect(box()?.checked).toBe(false));
    back();
    showAgain();
    await waitFor(() => expect(box()?.checked).toBe(false));
    expect(isHeld()).toBe(true);
  });
});

describe('while the window is open', () => {
  it.each<[NextSend, string]>([
    ['mint', `${MINT}${MINT_BOX}`],
    ['payment', `${PAYMENT}${PAYMENT_BOX}`],
  ])('the notice before a %s says when it was sent, and holds nothing', async (next, before) => {
    answers(onHome(FIRST), { open: [FIRST] });
    open({ next });
    await isSaid(before);
    answers([], { ended: [{ txid: FIRST, became: 'sent', by: null }] });
    await recordsChange();
    await isSaid('The transaction was sent.');
    expect(isHeld()).toBe(false);
    // The record ends some time after its transaction; the window goes on saying it.
    answers([], {});
    await recordsChange();
    expect(asked.tries).toHaveBeenCalledTimes(3);
    expect(said()).toBe('The transaction was sent.');
  });

  it.each<[string, TriesToScript['ended']]>([
    [
      'one that can never go through ends the notice',
      [{ txid: FIRST, became: 'never', by: SECOND }],
    ],
    [
      'another one that was sent is not the one told about',
      [{ txid: SECOND, became: 'sent', by: null }],
    ],
  ])('%s', async (_, ended) => {
    answers(onHome(FIRST), { open: [FIRST] });
    open({ next: 'payment' });
    await isSaid(`${PAYMENT}${PAYMENT_BOX}`);
    answers([], { ended });
    await recordsChange();
    await isSaid(null);
    expect(isHeld()).toBe(false);
  });

  it.each<[string, () => void]>([
    ['account', () => (asked.account.current = { fingerprint: 'aabbccdd', accountIndex: 1 })],
    ['network', () => (asked.network.current = { ...asked.network.current, id: 'another' })],
  ])('the answer for one %s does not count for another', async (_, change) => {
    const { showAgain } = open({ next: 'payment' });
    await isAnswered();
    expect(isHeld()).toBe(false);
    answers(onHome(FIRST), { open: [FIRST] });
    change();
    showAgain();
    expect(isHeld()).toBe(true);
    await isSaid(`${PAYMENT}${PAYMENT_BOX}`);
    expect(isHeld()).toBe(true);
  });

  it('its own transaction under way is no earlier one', async () => {
    const { showAgain } = open({ next: 'mint' });
    await isAnswered();
    showAgain({ isPaused: true });
    answers(onHome(FIRST), { open: [FIRST] });
    await recordsChange();
    expect(asked.tries).toHaveBeenCalledTimes(1);
    expect(said()).toBeNull();
    // It ended without an answer.
    showAgain({ isPaused: false });
    await isSaid(`${MINT}${MINT_BOX}`);
    expect(isHeld()).toBe(true);
  });
});
