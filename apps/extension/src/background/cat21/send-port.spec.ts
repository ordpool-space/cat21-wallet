import { BroadcastNotSentError, BroadcastOutcomeUnknownError } from 'ordpool-sdk/core';
import { describe, expect, it, vi } from 'vitest';

import {
  WalletDefaultNetworkConfigurationIds as NetworkIds,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import type { OwnSendLine, SendOutcome, TriesToScript } from '@shared/cat21/own-send-lines';
import {
  SEND_PORT,
  type ShownWallet,
  askOpenSends,
  askOutcomes,
  askSentBytes,
  askStandingOf,
  askTouchedAmong,
  askTrace,
  askTriesTo,
  closeLine,
  noteOverPort,
  sendAgainOverPort,
  sendOverPort,
} from '@shared/cat21/send-messages';
import type { SendOrder } from '@shared/cat21/send-order';
import { SEND_REFUSALS, SendRefusedError } from '@shared/cat21/send-refusals';
import type { StandingAnswer, StandingQuestion } from '@shared/cat21/spent-outpoints';

import { answerSendPort } from './send-port';

const TXID = 'ab'.repeat(32);
const COIN = `${'11'.repeat(32)}:0`;
const OTHER = `${'22'.repeat(32)}:1`;
const ORDER: SendOrder = {
  rawTx: '0200',
  accountId: 'aabbccdd:0',
  isAccountNamedByRequest: false,
  unlockId: 'this unlock',
  walletId: 'this wallet',
  networkId: 'mainnet',
  isNetworkNamedBySite: false,
  replacedTxid: null,
};

/** A transaction of the wallet's own. */
const OWN = { mayShareUnclear: false };
const LINE: OwnSendLine = {
  state: 'unclear',
  txid: TXID,
  at: 1,
  canSendAgain: true,
  minutes: 11,
  isFirstWaiting: false,
};
const TRIES: TriesToScript = {
  open: [TXID],
  ended: [
    { txid: 'e1'.repeat(32), became: 'never', by: 'e2'.repeat(32) },
    { txid: 'e3'.repeat(32), became: 'sent', by: null },
  ],
};
const SHOWN: ShownWallet = { accountId: 'aabbccdd:0', networkId: NetworkIds.testnet4 };
const OWNER = { accountId: 'aabbccdd:0', network: NetworkIds.testnet4 };
const SCRIPT = `0014${'a1'.repeat(20)}`;

function createEnd() {
  const messages: ((message: unknown) => void)[] = [];
  const ends: (() => void)[] = [];
  return { messages, ends, isOpen: true };
}

/** A window and a service worker on the two ends of a port, as Chrome connects them. */
function connected() {
  const wires = {
    isOwnPage: vi.fn((_sender: unknown) => true),
    sendTransaction: vi.fn((_order: SendOrder) => Promise.resolve(TXID)),
    noteTransaction: vi.fn(
      (_order: SendOrder, _outpoints: string[], _options: { mayShareUnclear: boolean }) =>
        Promise.resolve()
    ),
    coins: {
      standingOf: vi.fn((_question: StandingQuestion) =>
        Promise.resolve<StandingAnswer>({ standing: 'signed-before', unchecked: [OTHER] })
      ),
      touchedAmong: vi.fn((_outpoints: readonly string[]) =>
        Promise.resolve({
          held: new Map<string, 'sent' | 'unclear' | 'soon-free'>([[COIN, 'unclear']]),
          freed: new Set([OTHER]),
        })
      ),
    },
    sent: {
      bytesOf: vi.fn((_networkId: string, _txid: string) => Promise.resolve<string | null>('0a')),
    },
    ownSends: {
      linesOf: vi.fn((_owner: unknown) => Promise.resolve<OwnSendLine[]>([LINE])),
      orderToSendAgain: vi.fn((_owner: unknown, _txid: string) =>
        Promise.resolve<SendOrder | null>(ORDER)
      ),
      close: vi.fn((_owner: unknown, _txid: string) => Promise.resolve()),
      outcomesOf: vi.fn((_txids: readonly string[]) => Promise.resolve<SendOutcome[]>(TRIES.ended)),
      triesTo: vi.fn((_owner: unknown, _script: string) => Promise.resolve(TRIES)),
      hasTrace: vi.fn((_owner: unknown, _txid: string, _script: string) => Promise.resolve(true)),
    },
    networkOf: (id: string) =>
      Promise.resolve(Object.values(defaultNetworksKeyedById).find(network => network.id === id)),
  };
  const names: string[] = [];
  const window = createEnd();
  const worker = createEnd();
  function pass(to: ReturnType<typeof createEnd>, message: unknown) {
    const copy: unknown = JSON.parse(JSON.stringify(message));
    queueMicrotask(() => to.messages.forEach(listener => listener(copy)));
  }
  function endWorker() {
    queueMicrotask(() => window.ends.forEach(listener => listener()));
  }
  function connect({ name }: { name: string }) {
    names.push(name);
    answerSendPort(
      {
        sender: { id: 'a-sender' },
        postMessage: message => pass(window, message),
        disconnect: endWorker,
        onMessage: { addListener: listener => worker.messages.push(listener) },
      },
      wires
    );
    return {
      postMessage: (message: unknown) => pass(worker, message),
      disconnect: () => undefined,
      onMessage: {
        addListener: (listener: (message: unknown) => void) => window.messages.push(listener),
      },
      onDisconnect: { addListener: (listener: () => void) => window.ends.push(listener) },
    };
  }
  return { wires, names, connect, endWorker };
}

describe('a window has the service worker send', () => {
  it('and gets the txid', async () => {
    const { wires, names, connect } = connected();
    expect(await sendOverPort(connect, ORDER)).toBe(TXID);
    expect(names).toEqual([SEND_PORT]);
    expect(wires.isOwnPage).toHaveBeenCalledWith({ id: 'a-sender' });
    expect(wires.sendTransaction.mock.calls).toEqual([[ORDER]]);
  });

  it.each(SEND_REFUSALS)('and hears why the wallet sent nothing: %s', async reason => {
    const { wires, connect } = connected();
    wires.sendTransaction.mockRejectedValueOnce(new SendRefusedError(reason));
    await expect(sendOverPort(connect, ORDER)).rejects.toEqual(new SendRefusedError(reason));
  });

  it.each([
    ['busy', new BroadcastNotSentError(3)],
    ['turned down', new Error('broadcast HTTP 400: dust')],
    ['nobody can tell', new BroadcastOutcomeUnknownError('broadcast HTTP 502: oops')],
  ])('and gets the error its callers know: %s', async (_label, error) => {
    const { wires, connect } = connected();
    wires.sendTransaction.mockRejectedValueOnce(error);
    const failure: unknown = await sendOverPort(connect, ORDER).catch((err: unknown) => err);
    expect(failure).toEqual(error);
    expect(failure).toBeInstanceOf(error.constructor);
  });

  it('and does not know what became of it when the service worker ends', async () => {
    const { wires, connect, endWorker } = connected();
    wires.sendTransaction.mockReturnValueOnce(new Promise(() => undefined));
    const sending = sendOverPort(connect, ORDER);
    await vi.waitFor(() => expect(wires.sendTransaction).toHaveBeenCalled());
    endWorker();
    await expect(sending).rejects.toBeInstanceOf(BroadcastOutcomeUnknownError);
    expect(wires.sendTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('a window asks which coins are touched', () => {
  it('and gets both lists', async () => {
    const { wires, connect } = connected();
    expect(await askTouchedAmong(connect, [COIN, OTHER])).toEqual({
      held: new Map([[COIN, 'unclear']]),
      freed: new Set([OTHER]),
    });
    expect(wires.coins.touchedAmong).toHaveBeenCalledWith([COIN, OTHER]);
  });

  it('and is refused when that cannot be known', async () => {
    const { wires, connect } = connected();
    wires.coins.touchedAmong.mockRejectedValueOnce(new Error('storage is gone'));
    await expect(askTouchedAmong(connect, [COIN])).rejects.toThrow(
      'The wallet could not check which coins are already spent. Try again in a moment.'
    );
  });
});

describe('a window has a transaction noted that somebody else gets', () => {
  it.each([true, false])('and goes on once it is (mayShareUnclear: %s)', async mayShareUnclear => {
    const { wires, connect } = connected();
    await noteOverPort(connect, ORDER, [COIN], { mayShareUnclear });
    expect(wires.noteTransaction.mock.calls).toEqual([[ORDER, [COIN], { mayShareUnclear }]]);
    expect(wires.sendTransaction).not.toHaveBeenCalled();
  });

  it.each(SEND_REFUSALS)('and hears why it is not: %s', async reason => {
    const { wires, connect } = connected();
    wires.noteTransaction.mockRejectedValueOnce(new SendRefusedError(reason));
    await expect(noteOverPort(connect, ORDER, [COIN], OWN)).rejects.toEqual(
      new SendRefusedError(reason)
    );
  });

  it('and does not go on without an answer', async () => {
    const { wires, connect, endWorker } = connected();
    wires.noteTransaction.mockReturnValueOnce(new Promise(() => undefined));
    const noting = noteOverPort(connect, ORDER, [COIN], OWN);
    await vi.waitFor(() => expect(wires.noteTransaction).toHaveBeenCalled());
    endWorker();
    await expect(noting).rejects.toMatchObject({ reason: 'spent-coins-unreadable' });
  });
});

describe('a window asks whether a site may have coins signed', () => {
  const question = { outpoints: [COIN, OTHER], txid: TXID, networkId: 'an-added-network' };

  it('and gets the answer, with the coins nobody could tell about', async () => {
    const { wires, connect } = connected();
    expect(await askStandingOf(connect, question)).toEqual({
      standing: 'signed-before',
      unchecked: [OTHER],
    });
    expect(wires.coins.standingOf.mock.calls).toEqual([[question]]);
  });

  it('and waits no longer than it is told to', async () => {
    const { wires, connect } = connected();
    wires.coins.standingOf.mockReturnValueOnce(new Promise(() => undefined));
    const end = new AbortController();
    const asked = askStandingOf(connect, question, end.signal);
    await vi.waitFor(() => expect(wires.coins.standingOf).toHaveBeenCalled());
    end.abort();
    await expect(asked).rejects.toMatchObject({ reason: 'spent-coins-unreadable' });
  });

  it('and is refused when that cannot be known', async () => {
    const { wires, connect } = connected();
    wires.coins.standingOf.mockRejectedValueOnce(new Error('HTTP 503'));
    await expect(askStandingOf(connect, question)).rejects.toMatchObject({
      reason: 'spent-coins-unreadable',
    });
  });
});

describe('a window asks for the bytes of a transaction the wallet sent', () => {
  it.each(['0a', null])('and gets the answer: %s', async rawTx => {
    const { wires, connect } = connected();
    wires.sent.bytesOf.mockResolvedValueOnce(rawTx);
    expect(await askSentBytes(connect, 'mainnet', TXID)).toBe(rawTx);
    expect(wires.sent.bytesOf.mock.calls).toEqual([['mainnet', TXID]]);
  });

  it('and is refused when that cannot be known', async () => {
    const { wires, connect } = connected();
    wires.sent.bytesOf.mockRejectedValueOnce(new Error('storage is gone'));
    await expect(askSentBytes(connect, 'mainnet', TXID)).rejects.toMatchObject({
      reason: 'spent-coins-unreadable',
    });
  });
});

/** Every question a window has, with what it says when it gets no answer it can use. */
const questions: [
  string,
  (connect: Parameters<typeof sendOverPort>[0]) => Promise<unknown>,
  unknown,
][] = [
  ['send', connect => sendOverPort(connect, ORDER), expect.any(BroadcastOutcomeUnknownError)],
  [
    'note',
    connect => noteOverPort(connect, ORDER, [COIN], OWN),
    new SendRefusedError('spent-coins-unreadable'),
  ],
  [
    'standing',
    connect => askStandingOf(connect, { outpoints: [COIN], txid: null, networkId: 'mainnet' }),
    new SendRefusedError('spent-coins-unreadable'),
  ],
  [
    'touched',
    connect => askTouchedAmong(connect, [COIN]),
    new Error('The wallet could not check which coins are already spent. Try again in a moment.'),
  ],
  [
    'sent-bytes',
    connect => askSentBytes(connect, 'mainnet', TXID),
    new SendRefusedError('spent-coins-unreadable'),
  ],
];

/** A connection on which every question gets `answer`. */
function answeredWith(answer: unknown): Parameters<typeof sendOverPort>[0] {
  return () => {
    const listeners: ((message: unknown) => void)[] = [];
    return {
      postMessage: () => queueMicrotask(() => listeners.forEach(listener => listener(answer))),
      disconnect: () => undefined,
      onMessage: { addListener: listener => listeners.push(listener) },
      onDisconnect: { addListener: () => undefined },
    };
  };
}

describe('a window takes no answer of another shape', () => {
  const answers: unknown[] = [
    undefined,
    'sent',
    { kind: 'send' },
    { kind: 'send', answer: { result: 'sent', txid: 'no' } },
    { kind: 'send', answer: { result: 'refused', reason: 'tired' } },
    { kind: 'send', answer: { result: 'busy', retryAfterSeconds: 'soon' } },
    { kind: 'send', answer: { result: 'turned-down' } },
    { kind: 'send', answer: { result: 'unknown', turnedDown: null } },
    { kind: 'send', answer: { result: 'unknown', detail: 'no answer' } },
    { kind: 'send', answer: { result: 'done' } },
    { kind: 'note' },
    { kind: 'note', refusal: 'tired' },
    { kind: 'standing', standing: 'fine', unchecked: [] },
    { kind: 'standing', standing: 'free' },
    { kind: 'standing', standing: 'free', unchecked: ['11:0'] },
    { kind: 'touched', held: [], freed: ['11:0'] },
    { kind: 'touched', held: [[COIN, 'fine']], freed: [] },
    { kind: 'touched', held: [[COIN]], freed: [] },
    { kind: 'touched', freed: [] },
    { kind: 'sent-bytes' },
    { kind: 'sent-bytes', rawTx: 1 },
  ];

  it.each(questions)('%s', async (_label, askWith, told) => {
    for (const answer of answers) {
      await expect(askWith(answeredWith(answer)), JSON.stringify(answer)).rejects.toEqual(told);
    }
  });
});

describe('a window whose question the browser does not hand over says so in our words', () => {
  function failing(): never {
    throw new Error('Extension context invalidated.');
  }
  function connectFailingToPost() {
    const { connect } = connected();
    return (info: { name: string }) => ({ ...connect(info), postMessage: failing });
  }

  it.each(questions)('%s', async (label, askWith, answered) => {
    const told = label === 'send' ? new SendRefusedError('locked') : answered;
    await expect(askWith(failing)).rejects.toEqual(told);
    await expect(askWith(connectFailingToPost())).rejects.toEqual(told);
    // Only the read of the coins, which sends nothing, does not speak of it.
    const said = label === 'touched' ? /spent\. Try again/u : /nothing was sent/u;
    await expect(askWith(failing)).rejects.toThrow(said);
  });
});

/** What the service worker does with `message` from a sender, own or not. */
async function askedWith(message: unknown, isOwn: boolean) {
  const { wires } = connected();
  wires.isOwnPage.mockReturnValue(isOwn);
  const postMessage = vi.fn();
  const disconnect = vi.fn();
  answerSendPort(
    { postMessage, disconnect, onMessage: { addListener: listener => listener(message) } },
    wires
  );
  await vi.waitFor(() =>
    expect(postMessage.mock.calls.length + disconnect.mock.calls.length).toBe(1)
  );
  return { wires, postMessage, disconnect };
}

describe('the service worker cuts off, before anything is read or sent', () => {
  it.each([
    ['send', { kind: 'send', order: ORDER }],
    ['note', { kind: 'note', order: ORDER, outpoints: [COIN], mayShareUnclear: false }],
    ['standing', { kind: 'standing', outpoints: [COIN], txid: null, networkId: 'mainnet' }],
    ['touched', { kind: 'touched', outpoints: [COIN] }],
    ['sent-bytes', { kind: 'sent-bytes', networkId: 'mainnet', txid: TXID }],
  ])('any sender but our own pages: %s', async (_label, message) => {
    const { wires, disconnect } = await askedWith(message, false);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(wires.sendTransaction).not.toHaveBeenCalled();
    expect(wires.noteTransaction).not.toHaveBeenCalled();
    expect(wires.coins.standingOf).not.toHaveBeenCalled();
    expect(wires.coins.touchedAmong).not.toHaveBeenCalled();
    expect(wires.sent.bytesOf).not.toHaveBeenCalled();
    expect((await askedWith(message, true)).postMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nothing', undefined],
    ['a text', 'send'],
    ['another kind', { kind: 'hold', order: ORDER }],
    ['no order', { kind: 'send' }],
    ['a note that does not say it', { kind: 'note', order: ORDER, outpoints: [COIN] }],
    ['an order without its account', { kind: 'send', order: { ...ORDER, accountId: undefined } }],
    [
      'an order that does not say who named its account',
      { kind: 'send', order: { ...ORDER, isAccountNamedByRequest: undefined } },
    ],
    [
      'an order that does not say who named its network',
      { kind: 'send', order: { ...ORDER, isNetworkNamedBySite: undefined } },
    ],
    ['an order without its network', { kind: 'send', order: { ...ORDER, networkId: 7 } }],
    ['an order without its unlock', { kind: 'send', order: { ...ORDER, unlockId: undefined } }],
    ['an order without its wallet', { kind: 'send', order: { ...ORDER, walletId: undefined } }],
    [
      'an order that replaces no transaction',
      { kind: 'send', order: { ...ORDER, replacedTxid: 'no' } },
    ],
    ['a coin that is none', { kind: 'touched', outpoints: ['11:0'] }],
    ['a note without an order', { kind: 'note', outpoints: [COIN] }],
    ['a note without its coins', { kind: 'note', order: ORDER }],
    [
      'a txid that is none',
      { kind: 'standing', outpoints: [COIN], txid: '11', networkId: 'mainnet' },
    ],
    ['coins on no network', { kind: 'standing', outpoints: [COIN], txid: null }],
    ['the bytes of no transaction', { kind: 'sent-bytes', networkId: 'mainnet', txid: '11' }],
    ['the bytes on no network', { kind: 'sent-bytes', txid: TXID }],
  ])('a question of another shape: %s', async (_label, message) => {
    const { wires, disconnect } = await askedWith(message, true);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(wires.sendTransaction).not.toHaveBeenCalled();
  });
});

/** A page of a wallet that was reloaded meanwhile. */
function notConnecting(): never {
  throw new Error('Extension context invalidated.');
}

describe('a window asks about the sends of its account', () => {
  it('which are not known to be sent', async () => {
    const { wires, connect } = connected();
    expect(await askOpenSends(connect, SHOWN)).toEqual([LINE]);
    expect(wires.ownSends.linesOf).toHaveBeenCalledWith(OWNER);
  });

  it('which paid a script', async () => {
    const { wires, connect } = connected();
    expect(await askTriesTo(connect, SHOWN, SCRIPT)).toEqual(TRIES);
    expect(wires.ownSends.triesTo).toHaveBeenCalledWith(OWNER, SCRIPT);
  });

  it('what became of some, of any account', async () => {
    const { wires, connect } = connected();
    const txids = TRIES.ended.map(({ txid }) => txid);
    expect(await askOutcomes(connect, txids)).toEqual(TRIES.ended);
    expect(wires.ownSends.outcomesOf).toHaveBeenCalledWith(txids);
  });

  it.each([
    { txid: TXID, became: 'open', by: null },
    { txid: TXID, became: 'never', by: null },
    { txid: TXID, became: 'sent', by: 'another one' },
    { txid: 'no txid', became: 'sent', by: null },
  ])('and takes no outcome of another shape: %j', async outcome => {
    const connect = answeredWith({ kind: 'outcomes', outcomes: [outcome] });
    await expect(askOutcomes(connect, [TXID])).rejects.toThrow(
      'The wallet could not check whether an earlier transaction was sent.'
    );
  });

  it('whether anything is known of one', async () => {
    const { wires, connect } = connected();
    expect(await askTrace(connect, SHOWN, { txid: TXID, script: SCRIPT })).toBe(true);
    expect(wires.ownSends.hasTrace).toHaveBeenCalledWith(OWNER, TXID, SCRIPT);
  });

  it('and closes the line of one', async () => {
    const { wires, connect } = connected();
    await closeLine(connect, SHOWN, TXID);
    expect(wires.ownSends.close).toHaveBeenCalledWith(OWNER, TXID);
  });

  it('and hears it when that cannot be known', async () => {
    const told = 'The wallet could not check whether an earlier transaction was sent.';
    const { wires, connect } = connected();
    wires.ownSends.linesOf.mockRejectedValueOnce(new Error('own-sends-unreadable'));
    await expect(askOpenSends(connect, SHOWN)).rejects.toThrow(told);
    await expect(askOpenSends(connect, { ...SHOWN, networkId: 'elsewhere' })).rejects.toThrow(told);
    await expect(askOpenSends(notConnecting, SHOWN)).rejects.toThrow(told);
  });
});

describe('a window sends the same transaction again', () => {
  it('with the order the service worker has', async () => {
    const { wires, connect } = connected();
    expect(await sendAgainOverPort(connect, SHOWN, TXID)).toBe(TXID);
    expect(wires.ownSends.orderToSendAgain).toHaveBeenCalledWith(OWNER, TXID);
    expect(wires.sendTransaction.mock.calls).toEqual([[ORDER]]);
  });

  it('and nobody says "nothing was sent" when it is not there any more', async () => {
    const { wires, connect } = connected();
    wires.ownSends.orderToSendAgain.mockResolvedValueOnce(null);
    await expect(sendAgainOverPort(connect, SHOWN, TXID)).rejects.toBeInstanceOf(
      BroadcastOutcomeUnknownError
    );
    expect(wires.sendTransaction).not.toHaveBeenCalled();
  });

  it('nor when the question did not reach the service worker', async () => {
    await expect(sendAgainOverPort(notConnecting, SHOWN, TXID)).rejects.toBeInstanceOf(
      BroadcastOutcomeUnknownError
    );
  });
});

describe('questions about the sends are cut off', () => {
  const asked = [
    { kind: 'open-sends', wallet: SHOWN },
    { kind: 'send-again', wallet: SHOWN, txid: TXID },
    { kind: 'close-line', wallet: SHOWN, txid: TXID },
    { kind: 'tries-to', wallet: SHOWN, script: SCRIPT },
    { kind: 'outcomes', txids: [TXID] },
    { kind: 'trace', wallet: SHOWN, txid: TXID, script: SCRIPT },
  ];
  function expectNothingAsked(wires: ReturnType<typeof connected>['wires']) {
    for (const question of Object.values(wires.ownSends)) expect(question).not.toHaveBeenCalled();
    expect(wires.sendTransaction).not.toHaveBeenCalled();
  }

  it.each(asked)('from any sender but our own pages: $kind', async message => {
    const { wires, disconnect } = await askedWith(message, false);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expectNothingAsked(wires);
    expect((await askedWith(message, true)).postMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ...asked
      .filter(({ kind }) => kind !== 'outcomes')
      .map(({ kind, ...rest }) => ({ kind, ...rest, wallet: { accountId: 'aabbccdd:0' } })),
    { kind: 'outcomes', txids: TXID },
    { kind: 'outcomes', txids: ['11'] },
    { kind: 'send-again', wallet: SHOWN, txid: '11' },
    { kind: 'close-line', wallet: SHOWN },
    { kind: 'tries-to', wallet: SHOWN, script: 'an address' },
    { kind: 'trace', wallet: SHOWN, txid: TXID, script: '' },
  ])('in another shape: %j', async message => {
    const { wires, disconnect } = await askedWith(message, true);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expectNothingAsked(wires);
  });
});
